use super::AppState;
use crate::{engine::EngineCommand, types::api::MarketSnapshotDto};
use axum::extract::{
    ws::{Message, WebSocket, WebSocketUpgrade},
    State,
};
use futures_util::{SinkExt, StreamExt};

pub async fn stream(
    State(state): State<AppState>,
    ws: WebSocketUpgrade,
) -> axum::response::Response {
    ws.on_upgrade(move |socket| handle_socket(state, socket))
}

async fn handle_socket(state: AppState, socket: WebSocket) {
    let (mut sender, mut receiver) = socket.split();
    let mut timeframe = "5m".to_string();
    let mut step = 2i64;
    let mut imbalance = 3.0f64;
    let mut status_rx = state.feed_status_tx.subscribe();
    let mut snapshot_interval = tokio::time::interval(std::time::Duration::from_millis(100));

    send_status(&mut sender, state.feed_status.read().await.clone()).await;

    loop {
        tokio::select! {
            incoming = receiver.next() => {
                let Some(Ok(message)) = incoming else { break };
                match message {
                    Message::Text(text) => {
                        if let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) {
                            match value.get("type").and_then(|value| value.as_str()) {
                                Some("configure") => {
                                    if let Some(value) = value.get("timeframe").and_then(|value| value.as_str()) {
                                        timeframe = value.into();
                                    }
                                    if let Some(value) = value.get("step").and_then(|value| value.as_i64()) {
                                        step = value;
                                    }
                                    if let Some(value) = value.get("imbalanceRatio").and_then(|value| value.as_f64()) {
                                        imbalance = value;
                                    }
                                    let (reply, result) = tokio::sync::oneshot::channel();
                                    if state.engine.tx.send(EngineCommand::GetBootstrap {
                                        timeframe: timeframe.clone(),
                                        step,
                                        imbalance_ratio: imbalance,
                                        reply,
                                    }).await.is_ok() {
                                        if let Ok(snapshot) = result.await {
                                            send_snapshot(&mut sender, snapshot, "init").await;
                                        }
                                    }
                                }
                                Some("ping") => {
                                    let _ = sender.send(Message::Text("{\"type\":\"pong\"}".into())).await;
                                }
                                _ => {}
                            }
                        }
                    }
                    Message::Close(_) => break,
                    _ => {}
                }
            }
            status = status_rx.recv() => {
                if let Ok(status) = status {
                    send_status(&mut sender, status).await;
                }
            }
            _ = snapshot_interval.tick() => {
                let (reply, result) = tokio::sync::oneshot::channel();
                if state.engine.tx.send(EngineCommand::GetBootstrap {
                    timeframe: timeframe.clone(),
                    step,
                    imbalance_ratio: imbalance,
                    reply,
                }).await.is_ok() {
                    if let Ok(snapshot) = result.await {
                    send_snapshot(&mut sender, snapshot, "tick").await;
                    }
                }
            }
        }
    }
}

async fn send_snapshot(
    sender: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    snapshot: MarketSnapshotDto,
    event_type: &str,
) {
    let mut value = match serde_json::to_value(snapshot) {
        Ok(value) => value,
        Err(error) => {
            tracing::error!(%error, "Could not serialize market snapshot for WebSocket");
            return;
        }
    };
    value["type"] = serde_json::json!(event_type);
    if let Err(error) = sender.send(Message::Text(value.to_string().into())).await {
        tracing::debug!(%error, "Could not send market snapshot to WebSocket client");
    }
}

async fn send_status(
    sender: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    status: super::FeedStatus,
) {
    let value = serde_json::json!({
        "type": "status",
        "mode": status.mode,
        "provider": status.provider,
        "connected": status.connected,
        "latencyMs": status.latency_ms,
        "tps": status.tps,
        "resolvedSymbol": status.resolved_symbol,
        "lotSize": status.lot_size,
        "sessionDate": status.session_date,
        "isEstimatedDelta": status.is_estimated_delta,
        "marketOpen": status.market_open,
        "lastError": status.last_error
    });
    let _ = sender.send(Message::Text(value.to_string().into())).await;
}

use rusqlite::Connection;
use tokio::sync::mpsc;

pub enum PersistItem {
    Tick,
    Dom,
}

pub fn spawn_writer(mut rx: mpsc::Receiver<PersistItem>, path: String) {
    tokio::spawn(async move {
        let mut conn: Option<Connection> = Connection::open(path).ok();
        let mut batch = Vec::new();
        let mut interval = tokio::time::interval(std::time::Duration::from_millis(250));
        loop {
            tokio::select! {
                Some(item) = rx.recv() => {
                    batch.push(item);
                    if batch.len() >= 500 { flush(&mut conn, &mut batch); }
                }
                _ = interval.tick() => flush(&mut conn, &mut batch),
            }
        }
    });
}

fn flush(conn: &mut Option<Connection>, batch: &mut Vec<PersistItem>) {
    if batch.is_empty() {
        return;
    }
    if let Some(conn) = conn {
        let tx = conn.transaction();
        if let Ok(tx) = tx {
            let _ = tx.commit();
        }
    }
    batch.clear();
}

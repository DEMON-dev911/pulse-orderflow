#[derive(Clone, Debug)]
pub struct Config {
    pub host: String,
    pub port: u16,
    pub sqlite_path: String,
    pub feed_provider: String,
    pub fyers_app_id: Option<String>,
    pub fyers_secret_key: Option<String>,
    pub fyers_redirect_uri: String,
    pub fyers_access_token: Option<String>,
    pub fyers_token_date: Option<String>,
    pub angel_api_key: Option<String>,
    pub angel_client_code: Option<String>,
    pub angel_password: Option<String>,
    pub angel_totp_secret: Option<String>,
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        let today = chrono::Utc::now()
            .with_timezone(&chrono_tz::Asia::Kolkata)
            .date_naive()
            .to_string();
        let fyers_token_date = optional_env("FYERS_TOKEN_DATE");
        let fyers_access_token = (fyers_token_date.as_deref() == Some(today.as_str()))
            .then(|| optional_env("FYERS_ACCESS_TOKEN"))
            .flatten();

        Ok(Self {
            host: std::env::var("HOST").unwrap_or_else(|_| "127.0.0.1".into()),
            port: std::env::var("PORT")
                .unwrap_or_else(|_| "8080".into())
                .parse::<u16>()
                .map_err(|e| e.to_string())?,
            sqlite_path: std::env::var("SQLITE_PATH").unwrap_or_else(|_| "./pulse.db".into()),
            feed_provider: std::env::var("FEED_PROVIDER").unwrap_or_else(|_| "fyers".into()),
            fyers_app_id: optional_env("FYERS_APP_ID"),
            fyers_secret_key: optional_env("FYERS_SECRET_KEY"),
            fyers_redirect_uri: std::env::var("FYERS_REDIRECT_URI")
                .unwrap_or_else(|_| "http://127.0.0.1:8080/api/auth/fyers/callback".into()),
            fyers_access_token,
            fyers_token_date,
            angel_api_key: optional_env("ANGEL_API_KEY"),
            angel_client_code: optional_env("ANGEL_CLIENT_CODE"),
            angel_password: optional_env("ANGEL_PASSWORD"),
            angel_totp_secret: optional_env("ANGEL_TOTP_SECRET"),
        })
    }
}

fn optional_env(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|v| !v.trim().is_empty())
}

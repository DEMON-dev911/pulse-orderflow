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

pub fn normalize_provider(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "angel_one" | "angel" | "angelone" | "" => "angel_one".into(),
        "fyers" => "fyers".into(),
        other => other.into(),
    }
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

        let raw_provider =
            std::env::var("FEED_PROVIDER").unwrap_or_else(|_| "angel_one".into());
        let feed_provider = normalize_provider(&raw_provider);

        let angel_password = optional_env("ANGEL_PASSWORD").or_else(|| optional_env("ANGEL_PIN"));

        Ok(Self {
            host: std::env::var("HOST")
                .unwrap_or_else(|_| "127.0.0.1".into())
                .trim()
                .to_owned(),
            port: std::env::var("PORT")
                .unwrap_or_else(|_| "8080".into())
                .trim()
                .parse::<u16>()
                .map_err(|e| e.to_string())?,
            sqlite_path: std::env::var("SQLITE_PATH")
                .unwrap_or_else(|_| "./pulse.db".into())
                .trim()
                .to_owned(),
            feed_provider,
            fyers_app_id: optional_env("FYERS_APP_ID"),
            fyers_secret_key: optional_env("FYERS_SECRET_KEY"),
            fyers_redirect_uri: std::env::var("FYERS_REDIRECT_URI")
                .unwrap_or_else(|_| "http://127.0.0.1:8080/api/auth/fyers/callback".into())
                .trim()
                .to_owned(),
            fyers_access_token,
            fyers_token_date,
            angel_api_key: optional_env("ANGEL_API_KEY"),
            angel_client_code: optional_env("ANGEL_CLIENT_CODE"),
            angel_password,
            angel_totp_secret: optional_env("ANGEL_TOTP_SECRET"),
        })
    }
}

fn optional_env(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
}

#[cfg(test)]
mod tests {
    use super::normalize_provider;

    #[test]
    fn normalizes_angel_one_aliases_and_defaults() {
        assert_eq!(normalize_provider("angel_one"), "angel_one");
        assert_eq!(normalize_provider("angel"), "angel_one");
        assert_eq!(normalize_provider("AngelOne"), "angel_one");
        assert_eq!(normalize_provider(""), "angel_one");
        assert_eq!(normalize_provider("FYERS"), "fyers");
    }
}

# LiteLLM gateway: holds every provider key and enforces budgets and rate limits for the Astarion API.
FROM ghcr.io/berriai/litellm:v1.114.2@sha256:bbd6a42197374609fba9da8ca2e4a48d96cae2c60662d94ecd4627fe3481bec3
COPY config.yaml issue_api_key.py /app/
# Railway resolves private services ("gateway.railway.internal") over IPv6, which "::" listens on.
CMD ["--config", "/app/config.yaml", "--host", "::", "--port", "4000", "--num_workers", "1"]

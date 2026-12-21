"""Issues the virtual key the Astarion API uses (ASTARION_GATEWAY_KEY), with its budget and rate limits, and the grant
for the ElevenLabs route config.yaml declares (built-in provider routes need none). Prints the new key.

Run inside the gateway, which already has LITELLM_MASTER_KEY: `railway ssh --service gateway python /app/issue_api_key.py`.
"""

import json
import os
import urllib.request

body = {
    "key_alias": os.environ.get("KEY_ALIAS", "astarion-api"),
    "max_budget": float(os.environ.get("MAX_BUDGET_USD", "100")),
    "budget_duration": os.environ.get("BUDGET_DURATION", "30d"),
    "rpm_limit": int(os.environ.get("RPM_LIMIT", "300")),
    "tpm_limit": int(os.environ.get("TPM_LIMIT", "2000000")),
    "max_parallel_requests": int(os.environ.get("MAX_PARALLEL_REQUESTS", "24")),
    "metadata": {"allowed_passthrough_routes": ["/elevenlabs"]},
}
request = urllib.request.Request(
    f"{os.environ.get('GATEWAY_URL', 'http://[::1]:4000')}/key/generate",
    data=json.dumps(body).encode(),
    headers={"Authorization": f"Bearer {os.environ['LITELLM_MASTER_KEY']}", "Content-Type": "application/json"},
)
with urllib.request.urlopen(request) as response:
    print(json.load(response)["key"])

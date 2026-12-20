import requests
from app.config.settings import settings

OLLAMA_URL = settings.OLLAMA_URL

class OllamaError(Exception):
    """Ollama answered with an error (or no answer field) on the reply path.

    Deliberately carries no message: it must never hold model or email text.
    """


def generate(prompt, model, system=None, max_tokens=None):
    reply_path = system is not None or max_tokens is not None
    body = {
        "model": model,
        "prompt": prompt.strip(),
        "stream": False,
        "options": {
            "temperature": 0.2,
            "num_predict": max_tokens or 100
        }
    }
    if system is not None:
        body["system"] = system

    if reply_path:
        # A long email must not push the rules and the BEGIN line out of the window.
        body["options"]["num_ctx"] = 8192

    response = requests.post(
        OLLAMA_URL,
        json=body,
        timeout=40 if reply_path else 30
    )

    data = response.json()

    if reply_path and (not isinstance(data, dict) or "error" in data or "response" not in data):
        # An error from Ollama (for example a missing model) is "unavailable",
        # not "the model gave an empty answer".
        raise OllamaError()

    # The full response is deliberately not printed: on the reply path it is
    # the model's text about someone's email.

    return data.get("response", "")

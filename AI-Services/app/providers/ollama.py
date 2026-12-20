import requests
from app.config.settings import settings

OLLAMA_URL = settings.OLLAMA_URL

def generate(prompt, model, system=None, max_tokens=None):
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

    response = requests.post(
        OLLAMA_URL,
        json=body,
        timeout=30
    )

    data = response.json()

    # The full response is deliberately not printed: on the reply path it is
    # the model's text about someone's email.

    return data.get("response", "")

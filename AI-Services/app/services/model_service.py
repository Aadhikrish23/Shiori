import asyncio

from app.config.settings import settings
from app.providers.openai_provider import generate as openai_generate
from app.providers.ollama import generate as ollama_generate


async def call_model(prompt: str, *, system: str | None = None, max_tokens: int | None = None):
    """Call the configured model.

    With neither `system` nor `max_tokens` this is exactly the classifier call
    it always was. The reply endpoint passes both.
    """
    extra = {}
    if system is not None:
        extra["system"] = system
    if max_tokens is not None:
        extra["max_tokens"] = max_tokens

    if settings.AI_PROVIDER == "openai":
        return await openai_generate(prompt, **extra)

    loop = asyncio.get_running_loop()

    return await loop.run_in_executor(
        None,
        lambda: ollama_generate(
            prompt,
            settings.OLLAMA_MODEL_FAST,
            **extra
        )
    )

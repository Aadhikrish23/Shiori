import asyncio

from app.config.settings import settings
from app.providers.openai_provider import generate as openai_generate
from app.providers.ollama import generate as ollama_generate


async def call_model(prompt: str):
    if settings.AI_PROVIDER == "openai":
        return await openai_generate(prompt)

    loop = asyncio.get_running_loop()

    return await loop.run_in_executor(
        None,
        lambda: ollama_generate(
            prompt,
            settings.OLLAMA_MODEL_FAST
        )
    )
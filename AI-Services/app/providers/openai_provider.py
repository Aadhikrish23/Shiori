from openai import AsyncOpenAI
from app.config.settings import settings
import time
from app.utils.report_logger import create_report_file, append_report

client = AsyncOpenAI(api_key=settings.OPENAI_API_KEY)
REPORT_FILE = create_report_file("ai-usage")

CLASSIFIER_SYSTEM = "You are a strict email classifier. Return only JSON."

# Reply path only. The SDK would retry a timed-out call twice, so the model could be called for minutes after
# the 40 s asyncio.wait_for in services/reply.py (the real cap) has answered 504. No retries, and an SDK
# timeout clearly below that cap so wait_for stays the outer limit.
REPLY_SDK_TIMEOUT_SECONDS = 35

async def generate(prompt: str, system=None, max_tokens=None):
    start = time.time()

    kwargs = {}
    api = client
    if max_tokens is not None:
        # gpt-5 style reasoning models reject max_tokens and a custom temperature.
        kwargs["max_completion_tokens"] = max_tokens
    if system is not None:
        # Reply path only: bound the wait and never retry. The classifier keeps the client defaults.
        api = client.with_options(max_retries=0, timeout=REPLY_SDK_TIMEOUT_SECONDS)

    response = await api.chat.completions.create(
        model=settings.OPENAI_MODEL,
        messages=[
            {
                "role": "system",
                "content": system if system is not None else CLASSIFIER_SYSTEM
            },
            {
                "role": "user",
                "content": prompt
            }
        ],
        **kwargs
    )

    latency = int((time.time() - start) * 1000)
    usage = response.usage

    # Counts and lengths only, never text.
    append_report(REPORT_FILE, "====================")
    append_report(REPORT_FILE, f"Latency: {latency}ms")
    append_report(REPORT_FILE, f"Input Tokens: {usage.prompt_tokens}")
    append_report(REPORT_FILE, f"Output Tokens: {usage.completion_tokens}")
    append_report(REPORT_FILE, f"Total Tokens: {usage.total_tokens}")
    append_report(REPORT_FILE, f"Prompt Length: {len(prompt)}")

    return response.choices[0].message.content

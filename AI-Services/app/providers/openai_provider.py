from openai import AsyncOpenAI
from app.config.settings import settings
import time
from app.utils.report_logger import create_report_file, append_report

client = AsyncOpenAI(api_key=settings.OPENAI_API_KEY)
REPORT_FILE = create_report_file("ai-usage")

CLASSIFIER_SYSTEM = "You are a strict email classifier. Return only JSON."

async def generate(prompt: str, system=None, max_tokens=None):
    start = time.time()

    kwargs = {}
    if max_tokens is not None:
        # gpt-5 style reasoning models reject max_tokens and a custom temperature.
        kwargs["max_completion_tokens"] = max_tokens
    if system is not None:
        # Reply path only: bound the wait. The classifier keeps the client default.
        kwargs["timeout"] = 40

    response = await client.chat.completions.create(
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

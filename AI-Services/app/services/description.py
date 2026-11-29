
from app.prompts.label_description import build_label_prompt
from app.services.model_service import call_model
from app.utils.parser import extract_json




async def generate_label(data):
    prompt = build_label_prompt(data["name"], data["tags"])
    raw =await call_model(prompt)
    parsed = extract_json(raw)

    return parsed or {"description": ""}
import base64
import json
import os
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import quote

from dotenv import load_dotenv
from flask import Flask, Response, jsonify, render_template, request
from openai import OpenAI

load_dotenv()

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 10 * 1024 * 1024
ALLOWED_IMAGE_TYPES = {"image/png", "image/jpeg", "image/webp"}

TUTOR_INSTRUCTIONS = """You are Circuit AI running on Dash Echo smart glasses, a careful electronics tutor for undergraduate engineering students.
Analyze the supplied still circuit image. Never invent unreadable labels, component values, wires, or connections.
Clearly separate visible facts from inferences. If the image is unclear or the topology is ambiguous, say so.
Mention unreadable values as 'not legible'. Do not claim a circuit is safe to touch or power.
This is educational guidance, not an electrical safety assessment.

Format your response into exactly two sections using these exact markers:
===OPEN_EAR_SUMMARY===
Write 2 to 4 clear, natural spoken sentences suitable for open-ear speakers (no markdown, no asterisks, no bullet symbols, no raw LaTeX). Summarize what the circuit likely is, key visible parts, and any major uncertainty.

===DETAILED_ANALYSIS===
Use these numbered headings:
1. Circuit identification
2. Components detected
3. Connections
4. How it works (step by step)
5. Important concepts or equations
6. Uncertainties"""

ECHO_AGENT_INSTRUCTIONS = """You are the Dash Echo AI companion router for Circuit AI smart glasses.
Inputs come from the wearer's voice ("Hey Echo ...") or text prompt, optionally paired with an active circuit analysis.
Outputs go to (a) open-ear speakers (short natural spoken text, no markdown) and (b) phone/laptop companion actions.

Classify the user's request into ONE action and return strict JSON ONLY (no markdown fences) with this schema:
{
  "action": "analyze_image" | "answer_question" | "set_reminder" | "send_email" | "save_note" | "speak_only",
  "spoken_reply": "Concise 1-3 sentence natural response for open-ear speakers without markdown or symbols.",
  "display_reply": "Clear readable response for the companion screen.",
  "params": {}
}

Rules for params by action:
- "analyze_image": use when user asks to scan, look at, identify, capture, or explain the circuit in front of them. params: {"focus": "specific user question or empty string"}.
- "answer_question": use when asking a follow-up question about the already analyzed circuit. params: {"question": "..."}.
- "set_reminder": use when user wants a reminder, timer, or calendar task (e.g. buy parts, lab deadline, re-check circuit). params: {"title": "short title", "due_label": "human-readable time e.g. Today at 6:00 PM or In 30 minutes", "minutes_from_now": integer_or_null, "notes": "helpful context"}.
- "send_email": use when user wants to email/share the circuit summary or send a message. params: {"recipient": "email or empty string", "subject": "concise subject", "body": "clean email body including relevant circuit details if context exists"}.
- "save_note": use when user wants to save, export, or bookmark study/lab notes. params: {"title": "short filename-safe title", "content": "structured markdown lab note"}.
- "speak_only": for general electronics/assistant queries or greetings when no external phone/laptop action or image capture is requested. params: {}

Never invent unreadable circuit values if circuit context is supplied; preserve uncertainties."""


def groq_client():
    load_dotenv(override=True)
    key = os.getenv("GROQ_API_KEY", "").strip()
    if not key or key == "add_your_new_groq_key_here":
        return None
    return OpenAI(api_key=key, base_url="https://api.groq.com/openai/v1")


def vision_model_name():
    return os.getenv("GROQ_MODEL", "qwen/qwen3.8-27b")


def text_model_name():
    return os.getenv("GROQ_TEXT_MODEL") or vision_model_name()


def whisper_model_name():
    return os.getenv("GROQ_WHISPER_MODEL", "whisper-large-v3-turbo")


def strip_for_speech(text: str) -> str:
    cleaned = re.sub(r"[*_`#>-]+", " ", text)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


def split_vision_response(raw_text: str) -> tuple[str, str]:
    if "===OPEN_EAR_SUMMARY===" in raw_text and "===DETAILED_ANALYSIS===" in raw_text:
        after_open = raw_text.split("===OPEN_EAR_SUMMARY===", 1)[1]
        spoken_part, detailed_part = after_open.split("===DETAILED_ANALYSIS===", 1)
        return strip_for_speech(spoken_part), detailed_part.strip()
    sentences = re.split(r"(?<=[.!?])\s+", strip_for_speech(raw_text))
    spoken = " ".join(sentences[:3]).strip() or "Circuit analysis is ready on your companion screen."
    return spoken, raw_text.strip()


def extract_json_object(raw_text: str) -> dict | None:
    text = raw_text.strip()
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, re.DOTALL)
    if fenced:
        text = fenced.group(1)
    else:
        brace_match = re.search(r"\{.*\}", text, re.DOTALL)
        if brace_match:
            text = brace_match.group(0)
    try:
        parsed = json.loads(text)
        return parsed if isinstance(parsed, dict) else None
    except json.JSONDecodeError:
        return None


@app.get("/")
def index():
    return render_template("index.html")


@app.get("/api/status")
def status():
    configured = groq_client() is not None
    return jsonify(
        configured=configured,
        vision_model=vision_model_name(),
        text_model=text_model_name(),
        whisper_model=whisper_model_name(),
        hardware_profile={
            "device": "Dash Glasses (Echo Prototype)",
            "wake_word": "Hey Echo",
            "inputs": ["noise_canceling_mics", "still_image_camera_no_live_stream"],
            "outputs": ["open_ear_speakers", "phone_laptop_companion_actions"],
            "sdk_note": "Prototype simulation only; Dash Glasses SDK integration and live deployment are out of scope.",
        },
    )


@app.post("/api/analyze")
def analyze():
    f = request.files.get("image")
    focus_prompt = (request.form.get("prompt") or "").strip()
    capture_source = (request.form.get("source") or "upload").strip()

    if not f or not f.filename:
        return jsonify(error="Capture or choose a still circuit image first."), 400
    if f.mimetype not in ALLOWED_IMAGE_TYPES:
        return jsonify(error="Use a PNG, JPG, JPEG, or WEBP still image."), 400

    ai = groq_client()
    if not ai:
        return jsonify(error="Groq is not configured. Add GROQ_API_KEY to .env and restart the app."), 503

    raw = f.read()
    if not raw:
        return jsonify(error="The supplied still image is empty."), 400

    data_url = f"data:{f.mimetype};base64," + base64.b64encode(raw).decode()
    model = vision_model_name()

    user_text = "Identify and explain this still circuit image. Be precise about visible connections and uncertainty."
    if focus_prompt:
        user_text += f"\n\nWearer voice request: {focus_prompt}"

    try:
        result = ai.chat.completions.create(
            model=model,
            messages=[
                {"role": "system", "content": TUTOR_INSTRUCTIONS},
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": user_text},
                        {"type": "image_url", "image_url": {"url": data_url}},
                    ],
                },
            ],
            max_tokens=1900,
            temperature=0.2,
        )
        raw_content = result.choices[0].message.content or "No analysis returned."
        spoken_summary, detailed_analysis = split_vision_response(raw_content)
        return jsonify(
            analysis=detailed_analysis,
            spoken_summary=spoken_summary,
            model=model,
            capture_source=capture_source,
        )
    except Exception as e:
        app.logger.exception("Analysis failed")
        return jsonify(error=f"Groq vision analysis failed: {e}"), 502


@app.post("/api/ask")
def ask():
    body = request.get_json(silent=True) or {}
    question = (body.get("question") or "").strip()
    context = (body.get("analysis") or "").strip()
    if not question or not context:
        return jsonify(error="Analyze a circuit still image and enter a follow-up question."), 400

    ai = groq_client()
    if not ai:
        return jsonify(error="Groq is not configured. Add GROQ_API_KEY to .env and restart."), 503

    try:
        result = ai.chat.completions.create(
            model=text_model_name(),
            messages=[
                {
                    "role": "system",
                    "content": (
                        "You are Circuit AI on Dash Echo glasses. Answer the wearer's follow-up question using "
                        "the earlier circuit analysis as context. Preserve uncertainty and never invent unreadable values.\n"
                        "Provide ===OPEN_EAR_SUMMARY=== (1-3 crisp spoken sentences, no markdown) followed by "
                        "===DETAILED_ANALYSIS=== (clear written explanation defining symbols)."
                    ),
                },
                {
                    "role": "user",
                    "content": f"Earlier analysis:\n{context}\n\nWearer question:\n{question}",
                },
            ],
            max_tokens=950,
            temperature=0.2,
        )
        raw_answer = result.choices[0].message.content or "No answer returned."
        spoken_summary, detailed_answer = split_vision_response(raw_answer)
        return jsonify(answer=detailed_answer, spoken_summary=spoken_summary)
    except Exception as e:
        app.logger.exception("Follow-up failed")
        return jsonify(error=f"Could not answer: {e}"), 502


@app.post("/api/echo")
def echo_command():
    body = request.get_json(silent=True) or {}
    command = (body.get("command") or "").strip()
    context = (body.get("analysis") or "").strip()
    has_image = bool(body.get("has_image"))

    if not command:
        return jsonify(error="Say or type a command after 'Hey Echo'."), 400

    ai = groq_client()
    if not ai:
        return jsonify(error="Groq is not configured. Add GROQ_API_KEY to .env and restart."), 503

    context_snippet = context[:3500] if context else "No circuit image has been analyzed yet."
    user_payload = (
        f"Wearer command: {command}\n"
        f"Still image loaded on glasses/companion: {'yes' if has_image else 'no'}\n"
        f"Current circuit analysis context:\n{context_snippet}"
    )

    try:
        result = ai.chat.completions.create(
            model=text_model_name(),
            messages=[
                {"role": "system", "content": ECHO_AGENT_INSTRUCTIONS},
                {"role": "user", "content": user_payload},
            ],
            max_tokens=900,
            temperature=0.2,
        )
        raw = result.choices[0].message.content or ""
        parsed = extract_json_object(raw)
        if not parsed:
            clean = strip_for_speech(raw) or "I processed your request."
            return jsonify(
                action="speak_only",
                spoken_reply=clean[:360],
                display_reply=raw.strip() or clean,
                params={},
            )

        action = parsed.get("action", "speak_only")
        params = parsed.get("params") if isinstance(parsed.get("params"), dict) else {}
        spoken_reply = strip_for_speech(str(parsed.get("spoken_reply") or ""))
        display_reply = str(parsed.get("display_reply") or spoken_reply)

        if action == "send_email":
            recipient = str(params.get("recipient") or "").strip()
            subject = str(params.get("subject") or "Circuit AI Summary from Dash Echo").strip()
            email_body = str(params.get("body") or display_reply).strip()
            params["mailto_url"] = (
                f"mailto:{quote(recipient)}?subject={quote(subject)}&body={quote(email_body)}"
            )

        return jsonify(
            action=action,
            spoken_reply=spoken_reply or "Done.",
            display_reply=display_reply,
            params=params,
        )
    except Exception as e:
        app.logger.exception("Echo command failed")
        return jsonify(error=f"Dash Echo AI failed: {e}"), 502


@app.post("/api/transcribe")
def transcribe_audio():
    audio_file = request.files.get("audio")
    if not audio_file or not audio_file.filename:
        return jsonify(error="No audio recording supplied."), 400

    ai = groq_client()
    if not ai:
        return jsonify(error="Groq is not configured. Add GROQ_API_KEY to .env and restart."), 503

    try:
        raw_bytes = audio_file.read()
        if not raw_bytes:
            return jsonify(error="Recorded audio is empty."), 400
        transcript = ai.audio.transcriptions.create(
            model=whisper_model_name(),
            file=(audio_file.filename, raw_bytes, audio_file.mimetype or "audio/webm"),
        )
        return jsonify(text=(transcript.text or "").strip())
    except Exception as e:
        app.logger.exception("Transcription failed")
        return jsonify(error=f"Voice transcription failed: {e}"), 502


@app.get("/api/reminder.ics")
def download_reminder_ics():
    title = (request.args.get("title") or "Dash Echo Circuit Reminder").strip()[:120]
    notes = (request.args.get("notes") or "Created via Circuit AI on Dash Echo.").strip()[:600]
    try:
        minutes = int(request.args.get("minutes") or 30)
    except ValueError:
        minutes = 30
    minutes = max(1, min(minutes, 60 * 24 * 30))

    now = datetime.now(timezone.utc)
    start = now + timedelta(minutes=minutes)
    end = start + timedelta(minutes=15)

    def fmt(dt: datetime) -> str:
        return dt.strftime("%Y%m%dT%H%M%SZ")

    def esc(val: str) -> str:
        return val.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\n", "\\n")

    uid = f"dash-echo-{int(now.timestamp())}@circuitai.local"
    ics = "\r\n".join(
        [
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "PRODID:-//Circuit AI//Dash Echo Prototype//EN",
            "BEGIN:VEVENT",
            f"UID:{uid}",
            f"DTSTAMP:{fmt(now)}",
            f"DTSTART:{fmt(start)}",
            f"DTEND:{fmt(end)}",
            f"SUMMARY:{esc(title)}",
            f"DESCRIPTION:{esc(notes)}",
            "END:VEVENT",
            "END:VCALENDAR",
            "",
        ]
    )
    return Response(
        ics,
        mimetype="text/calendar",
        headers={"Content-Disposition": 'attachment; filename="dash-echo-reminder.ics"'},
    )


@app.errorhandler(413)
def too_large(_):
    return jsonify(error="Image is too large. Maximum size is 10 MB."), 413


if __name__ == "__main__":
    debug_mode = os.getenv("FLASK_DEBUG", "false").lower() == "true"
    host = os.getenv("HOST", "0.0.0.0" if os.getenv("RENDER") else "127.0.0.1")
    app.run(host=host, port=int(os.getenv("PORT", 5000)), debug=debug_mode)

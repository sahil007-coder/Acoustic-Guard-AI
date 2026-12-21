"""
AcousticGuard AI - Main Flask Web Application & REST API
Provides web interface and real-time inference endpoints for environmental sound recognition.
"""

import os
import sys
import warnings
import tempfile

# Suppress all backend stderr warnings before loading dependencies
os.environ["TF_ENABLE_ONEDNN_OPTS"] = "0"
os.environ["TF_CPP_MIN_LOG_LEVEL"] = "3"
os.environ["MPLCONFIGDIR"] = os.path.join(tempfile.gettempdir(), "matplotlib")
warnings.filterwarnings("ignore")

import base64
from flask import Flask, render_template, request, jsonify, send_from_directory
from flask_cors import CORS

from audio_utils import (
    load_audio_from_bytes, load_audio_from_file, extract_log_mel_spectrogram
)
from model import AcousticGuardModel, CLASSES, HAZARD_CLASSES
from alert_manager import AlertManager

app = Flask(__name__)
app.json.sort_keys = False
CORS(app)

# Initialize Model and Alert Manager Singletons
model = AcousticGuardModel()
alert_manager = AlertManager()

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
SAMPLES_DIR = os.path.join(BASE_DIR, "samples")

SAMPLE_ALIASES = {
    "sample_ambient.wav": "sample1.wav",
    "sample_baby_cry.wav": "sample2.wav",
    "sample_car_horn.wav": "sample3.wav",
    "sample_dog_bark.wav": "sample4.wav",
    "sample_door_knock.wav": "sample5.wav",
    "sample_fire_alarm.wav": "sample6.wav",
    "sample_glass_break.wav": "sample7.wav",
    "sample_siren.wav": "sample8.wav",
}


def _resolve_sample_path(filename: str) -> str:
    """Resolves a sample filename with fallback support for numbered sample aliases."""
    safe_name = os.path.basename(filename)
    direct = os.path.join(SAMPLES_DIR, safe_name)
    if os.path.exists(direct):
        return direct
    alias = SAMPLE_ALIASES.get(safe_name)
    if alias:
        aliased = os.path.join(SAMPLES_DIR, alias)
        if os.path.exists(aliased):
            return aliased
    return ""


@app.route("/")
def index():
    """Renders the primary Accessible Alert Dashboard."""
    return render_template("index.html", classes=CLASSES, hazards=list(HAZARD_CLASSES))


@app.route("/manifest.json")
def manifest():
    """Serves the PWA Web App Manifest at root scope."""
    return send_from_directory(
        os.path.join(BASE_DIR, "static"),
        "manifest.json",
        mimetype="application/manifest+json"
    )


@app.route("/sw.js")
def service_worker():
    """Serves the PWA Service Worker at root scope."""
    return send_from_directory(
        os.path.join(BASE_DIR, "static"),
        "sw.js",
        mimetype="application/javascript"
    )


@app.route("/api/predict", methods=["POST"])
def predict():
    """
    Inference endpoint supporting:
    1. Direct audio file upload (multipart/form-data: 'audio')
    2. Base64 audio string (JSON: {'audio_base64': '...'})
    3. Built-in sample trigger (JSON: {'sample_name': 'sample_siren.wav'})
    """
    try:
        audio_array = None
        raw_threshold = None

        if request.is_json and request.json:
            raw_threshold = request.json.get("threshold")
        elif "threshold" in request.form:
            raw_threshold = request.form.get("threshold")

        if raw_threshold is not None:
            try:
                t_val = float(raw_threshold)
                if t_val > 1.0:
                    t_val /= 100.0
                alert_manager.confidence_threshold = max(0.50, min(0.95, t_val))
            except (TypeError, ValueError):
                pass

        # Case 1: Sample name provided in JSON
        if request.is_json and request.json and "sample_name" in request.json:
            sample_name = request.json["sample_name"]
            sample_path = _resolve_sample_path(sample_name)
            if not sample_path:
                return jsonify({"error": f"Sample '{sample_name}' not found"}), 404
            audio_array = load_audio_from_file(sample_path)

        # Case 2: Base64 audio provided in JSON
        elif request.is_json and request.json and "audio_base64" in request.json:
            b64_data = request.json["audio_base64"]
            if "," in b64_data:
                b64_data = b64_data.split(",")[1]
            audio_bytes = base64.b64decode(b64_data)
            audio_array = load_audio_from_bytes(audio_bytes)

        # Case 3: File upload via multipart/form-data
        elif "audio" in request.files:
            file = request.files["audio"]
            audio_bytes = file.read()
            audio_array = load_audio_from_bytes(audio_bytes)

        if audio_array is None:
            return jsonify({"error": "No valid audio payload provided"}), 400

        # Dead silence / muted mic guard -> classify cleanly as Normal Ambient
        if float(max(abs(audio_array.min()), abs(audio_array.max()))) < 1e-5:
            probs = {cls: (0.98 if cls == "Normal Ambient" else 0.0028) for cls in CLASSES}
            raw_pred = {
                "predicted_class": "Normal Ambient",
                "class_index": CLASSES.index("Normal Ambient"),
                "confidence": 0.98,
                "is_hazard": False,
                "all_probabilities": probs,
            }
        else:
            # Feature Extraction: Log-Mel Spectrogram (128, 94, 1)
            spectrogram = extract_log_mel_spectrogram(audio_array)

            # CNN Model Inference
            raw_pred = model.predict(spectrogram)

        # Prediction Stabilization & Alert Assessment
        stabilized_result = alert_manager.process_prediction(raw_pred)

        return jsonify({
            "success": True,
            **stabilized_result
        })

    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route("/api/samples", methods=["GET"])
def get_samples():
    """Returns available built-in test audio samples."""
    samples = []
    if os.path.exists(SAMPLES_DIR):
        for f in sorted(os.listdir(SAMPLES_DIR)):
            if f.endswith(".wav"):
                samples.append({
                    "filename": f,
                    "label": f.replace("sample_", "").replace(".wav", "").replace("_", " ").title()
                })
    return jsonify({"samples": samples})


@app.route("/api/sample/<filename>", methods=["GET"])
def serve_sample(filename):
    """Serves sample audio files for in-browser playback."""
    resolved = _resolve_sample_path(filename)
    if not resolved:
        return jsonify({"error": f"Sample '{filename}' not found"}), 404
    return send_from_directory(SAMPLES_DIR, os.path.basename(resolved))


@app.route("/api/history", methods=["GET"])
def get_history():
    """Returns detection event audit log."""
    return jsonify({"history": alert_manager.get_audit_log()})


@app.route("/api/clear_history", methods=["POST"])
def clear_history():
    """Clears detection event history."""
    alert_manager.clear_audit_log()
    return jsonify({"success": True, "message": "History cleared"})


@app.route("/api/health", methods=["GET"])
def health():
    """Healthcheck endpoint for Render, local monitoring, and Hugging Face Spaces."""
    return jsonify({
        "status": "healthy",
        "service": "AcousticGuard AI",
        "model_loaded": model.is_loaded,
        "backend": model.backend,
        "classes_count": len(CLASSES)
    })


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    print(f"\n=======================================================")
    print(f"🚀 AcousticGuard AI Web App Running on http://127.0.0.1:{port}")
    print(f"=======================================================\n")
    app.run(host="0.0.0.0", port=port, debug=False)

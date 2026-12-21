"""
AcousticGuard AI - CNN Classifier Architecture & Inference Engine
Defines the Convolutional Neural Network for environmental hazard sound classification.
Supports lightweight TFLite runtime (Render/edge) and full Keras fallback cleanly.
"""

import os
import threading
import warnings
import tempfile

# Complete suppression of backend stderr warnings
os.environ["TF_ENABLE_ONEDNN_OPTS"] = "0"
os.environ["TF_CPP_MIN_LOG_LEVEL"] = "3"
os.environ["MPLCONFIGDIR"] = os.path.join(tempfile.gettempdir(), "matplotlib")
warnings.filterwarnings("ignore")

import numpy as np

# Defined Target Classes (aligned with ESC-50 Environmental Benchmarks & Accessibility Needs)
CLASSES = [
    "Siren (Emergency Vehicle)",
    "Car Horn (Traffic)",
    "Fire / Smoke Alarm",
    "Glass Breaking",
    "Dog Barking",
    "Door Knock / Bell",
    "Crying Baby",
    "Normal Ambient"
]

# High-priority danger classes that trigger emergency visual strobes & haptic alerts
HAZARD_CLASSES = {
    "Siren (Emergency Vehicle)",
    "Car Horn (Traffic)",
    "Fire / Smoke Alarm",
    "Glass Breaking"
}

NUM_CLASSES = len(CLASSES)
INPUT_SHAPE = (128, 94, 1)  # (n_mels, time_frames, channels)
MODELS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "models")
DEFAULT_WEIGHTS_PATH = os.path.join(MODELS_DIR, "acousticguard.keras")
DEFAULT_TFLITE_PATH = os.path.join(MODELS_DIR, "acousticguard.tflite")


def _configure_tf():
    """Lazily imports TensorFlow with dynamic GPU memory growth."""
    import tensorflow as tf
    tf.get_logger().setLevel("ERROR")
    try:
        gpus = tf.config.list_physical_devices("GPU")
        if gpus:
            for gpu in gpus:
                tf.config.experimental.set_memory_growth(gpu, True)
    except Exception:
        pass
    return tf


def _get_tflite_interpreter_class():
    """Returns lightweight TFLite Interpreter class if available."""
    try:
        from ai_edge_litert.interpreter import Interpreter
        return Interpreter
    except ImportError:
        pass
    try:
        from tflite_runtime.interpreter import Interpreter
        return Interpreter
    except ImportError:
        pass
    try:
        tf = _configure_tf()
        return tf.lite.Interpreter
    except ImportError:
        return None


def build_acousticguard_cnn(input_shape=INPUT_SHAPE, num_classes=NUM_CLASSES):
    """
    Constructs a high-accuracy 2D Convolutional Neural Network
    for real-time inference on Log-Mel Spectrogram inputs.
    """
    tf = _configure_tf()
    keras = tf.keras
    layers = keras.layers

    model = keras.Sequential([
        layers.Input(shape=input_shape),

        # Conv Block 1
        layers.Conv2D(32, kernel_size=(3, 3), activation='relu', padding='same'),
        layers.MaxPooling2D(pool_size=(2, 2)),
        layers.Dropout(0.20),

        # Conv Block 2
        layers.Conv2D(64, kernel_size=(3, 3), activation='relu', padding='same'),
        layers.MaxPooling2D(pool_size=(2, 2)),
        layers.Dropout(0.25),

        # Conv Block 3
        layers.Conv2D(128, kernel_size=(3, 3), activation='relu', padding='same'),
        layers.MaxPooling2D(pool_size=(2, 2)),
        layers.Dropout(0.30),

        # Dense Head
        layers.Flatten(),
        layers.Dense(128, activation='relu'),
        layers.Dropout(0.35),
        layers.Dense(num_classes, activation='softmax', name="posterior_probabilities")
    ], name="AcousticGuard_CNN")

    model.compile(
        optimizer=keras.optimizers.Adam(learning_rate=0.001),
        loss='sparse_categorical_crossentropy',
        metrics=['accuracy']
    )
    return model


class AcousticGuardModel:
    """
    Inference wrapper supporting lightweight TFLite first and Keras fallback.
    """
    def __init__(self, weights_path: str = DEFAULT_WEIGHTS_PATH, tflite_path: str = DEFAULT_TFLITE_PATH):
        self.weights_path = weights_path
        self.tflite_path = tflite_path
        self.model = None
        self.interpreter = None
        self._input_details = None
        self._output_details = None
        self._lock = threading.Lock()
        self.backend = "none"
        self._load_or_build()

    @property
    def is_loaded(self) -> bool:
        return self.interpreter is not None or self.model is not None

    def _load_or_build(self):
        # 1. Prefer lightweight TFLite runtime (~50-90 MB RAM, <0.2s boot)
        if os.path.exists(self.tflite_path):
            interpreter_cls = _get_tflite_interpreter_class()
            if interpreter_cls is not None:
                try:
                    interp = interpreter_cls(model_path=self.tflite_path)
                    interp.allocate_tensors()
                    self.interpreter = interp
                    self._input_details = interp.get_input_details()
                    self._output_details = interp.get_output_details()
                    self.backend = "tflite"
                    print(f"[AcousticGuardModel] Loaded TFLite model from {self.tflite_path}")
                    return
                except Exception as e:
                    print(f"[AcousticGuardModel] TFLite load failed ({e}), trying Keras...")

        # 2. Fallback to Keras weights
        tf = _configure_tf()
        if os.path.exists(self.weights_path):
            try:
                self.model = tf.keras.models.load_model(self.weights_path)
                self.backend = "keras"
                print(f"[AcousticGuardModel] Loaded trained model weights from {self.weights_path}")
                return
            except Exception as e:
                print(f"[AcousticGuardModel] Failed to load {self.weights_path} ({e}). Retraining...")

        # 3. Auto-train and export weights if missing
        print("[AcousticGuardModel] Training model weights on initial startup...")
        try:
            from train import train_and_export
            train_and_export()
            self.model = tf.keras.models.load_model(self.weights_path)
            self.backend = "keras"
            print(f"[AcousticGuardModel] Model trained and loaded successfully from {self.weights_path}")
        except Exception as e:
            print(f"[AcousticGuardModel] Fallback to direct model compilation: {e}")
            self.model = build_acousticguard_cnn()
            self.backend = "keras"

    def predict(self, spectrogram: np.ndarray) -> dict:
        """
        Runs inference on a single spectrogram of shape (128, 94, 1) or batch (N, 128, 94, 1).
        """
        if spectrogram.ndim == 3:
            spectrogram = np.expand_dims(spectrogram, axis=0)
        spectrogram = spectrogram.astype(np.float32, copy=False)

        if self.interpreter is not None:
            with self._lock:
                self.interpreter.set_tensor(self._input_details[0]["index"], spectrogram)
                self.interpreter.invoke()
                probs = self.interpreter.get_tensor(self._output_details[0]["index"])[0]
        else:
            probs = self.model.predict(spectrogram, verbose=0)[0]

        top_idx = int(np.argmax(probs))
        top_class = CLASSES[top_idx]
        confidence = float(probs[top_idx])
        is_hazard = top_class in HAZARD_CLASSES

        probabilities_dict = {
            CLASSES[i]: round(float(probs[i]), 4)
            for i in range(len(CLASSES))
        }

        return {
            "predicted_class": top_class,
            "class_index": top_idx,
            "confidence": round(confidence, 4),
            "is_hazard": is_hazard,
            "all_probabilities": probabilities_dict
        }

// OpenCV.js is ~8MB, so it's loaded lazily on first use (the first "remove
// the blemish" / "heal this" style prompt) rather than on app start.

declare global {
  interface Window {
    cv: any;
  }
}

const OPENCV_URL = "https://docs.opencv.org/4.9.0/opencv.js";

let loadingPromise: Promise<any> | null = null;

export function loadOpenCv(onProgress?: (msg: string) => void): Promise<any> {
  if (window.cv?.Mat) return Promise.resolve(window.cv);
  if (loadingPromise) return loadingPromise;

  onProgress?.("loading OpenCV.js (first time only)…");

  loadingPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = OPENCV_URL;
    script.async = true;
    script.onload = () => {
      const cv = window.cv;
      if (!cv) {
        reject(new Error("OpenCV.js loaded but window.cv is missing"));
        return;
      }
      // Some builds are ready immediately; others need onRuntimeInitialized.
      if (cv.Mat) {
        resolve(cv);
      } else {
        cv.onRuntimeInitialized = () => {
          onProgress?.("OpenCV.js ready");
          resolve(cv);
        };
      }
    };
    script.onerror = () => reject(new Error("Failed to load OpenCV.js — check your network connection"));
    document.head.appendChild(script);
  });

  return loadingPromise;
}

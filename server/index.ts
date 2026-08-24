import express, { type Request, type Response } from "express";
import cors from "cors";
import "dotenv/config";

// Requires Node 18+ (global fetch, FormData, Blob).

const app = express();
app.use(cors());
app.use(express.json({ limit: "30mb" }));

const STABILITY_API_KEY = process.env.STABILITY_API_KEY;
const STABILITY_URL = "https://api.stability.ai/v2beta/stable-image/edit/inpaint";
const PORT = Number(process.env.PORT) || 8787;

function dataUrlToBuffer(dataUrl: string): Buffer {
  const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
  return Buffer.from(base64, "base64");
}

interface FillRequestBody {
  image: string; // data URL, full-size photo
  mask: string; // data URL, white = fill, black = keep
  prompt: string;
}

app.post("/api/generative-fill", async (req: Request, res: Response) => {
  if (!STABILITY_API_KEY) {
    res.status(500).json({
      error: "STABILITY_API_KEY is not set. Copy server/.env.example to server/.env and add your key.",
    });
    return;
  }

  const { image, mask, prompt } = req.body as Partial<FillRequestBody>;
  if (!image || !mask || !prompt) {
    res.status(400).json({ error: "image, mask, and prompt are all required" });
    return;
  }

  try {
    const form = new FormData();
    form.append("image", new Blob([dataUrlToBuffer(image)], { type: "image/png" }), "image.png");
    form.append("mask", new Blob([dataUrlToBuffer(mask)], { type: "image/png" }), "mask.png");
    form.append("prompt", prompt);
    form.append("output_format", "png");

    const response = await fetch(STABILITY_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${STABILITY_API_KEY}`,
        Accept: "image/*",
      },
      body: form,
    });

    if (!response.ok) {
      const text = await response.text();
      res.status(response.status).json({ error: `Provider error: ${text}` });
      return;
    }

    const arrayBuffer = await response.arrayBuffer();
    const base64 = Buffer.from(arrayBuffer).toString("base64");
    res.json({ image: `data:image/png;base64,${base64}` });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.get("/health", (_req: Request, res: Response) => {
  res.json({ ok: true, hasKey: Boolean(STABILITY_API_KEY) });
});

app.listen(PORT, () => {
  console.log(`Generative-fill proxy listening on http://localhost:${PORT}`);
  if (!STABILITY_API_KEY) {
    console.warn("⚠  STABILITY_API_KEY not set — /api/generative-fill will return 500 until it is.");
  }
});

import { NextResponse } from "next/server";

type GenerateScriptPayload = {
  prompt?: string;
  duration?: number;
};

type ScriptSegment = {
  text: string;
  start: number;
  end: number;
};

const model = "gpt-4o-mini";

const schema = {
  name: "shorts_script",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["narrationSegments"],
    properties: {
      narrationSegments: {
        type: "array",
        minItems: 3,
        items: {
          type: "object",
          required: ["text", "start", "end"],
          additionalProperties: false,
          properties: {
            text: {
              type: "string",
              description:
                "Short narration sentence or phrase that will be spoken aloud. Avoid quotation marks.",
            },
            start: {
              type: "number",
              description:
                "Segment start time in seconds from the beginning of the video.",
            },
            end: {
              type: "number",
              description:
                "Segment end time in seconds from the beginning of the video.",
            },
          },
        },
      },
    },
  },
};

export async function POST(request: Request) {
  if (!process.env.OPENAI_API_KEY) {
    return NextResponse.json(
      { error: "OPENAI_API_KEY is not configured." },
      { status: 500 },
    );
  }

  let body: GenerateScriptPayload;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const prompt = body.prompt?.trim();
  const duration = Number(body.duration);

  if (!prompt) {
    return NextResponse.json(
      { error: "Prompt is required." },
      { status: 400 },
    );
  }

  if (!Number.isFinite(duration) || duration <= 0) {
    return NextResponse.json(
      { error: "Duration must be a positive number." },
      { status: 400 },
    );
  }

  try {
    const openAiResponse = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        temperature: 0.7,
        response_format: {
          type: "json_schema",
          json_schema: schema,
        },
        messages: [
          {
            role: "system",
            content:
              "You are a creative director generating voiceover scripts for YouTube Shorts. Keep language punchy, energetic, and suitable for narration. Always respond with valid JSON matching the required schema. Ensure the start times begin at 0, segments are contiguous, and the final end time exactly matches the requested duration.",
          },
          {
            role: "user",
            content: `Create a high-energy, story-driven script for a YouTube Short based on this prompt: "${prompt}". The total runtime must be ${duration} seconds. Use between 3 and 8 short narration segments that guide the visuals beat-by-beat.`,
          },
        ],
      }),
    });

    if (!openAiResponse.ok) {
      const errorText = await openAiResponse.text();
      console.error("OpenAI error:", errorText);
      return NextResponse.json(
        { error: "Failed to generate script." },
        { status: openAiResponse.status },
      );
    }

    const raw = await openAiResponse.json();
    const content = raw?.choices?.[0]?.message?.content;

    if (!content) {
      return NextResponse.json(
        { error: "OpenAI returned an empty response." },
        { status: 502 },
      );
    }

    let parsed;
    try {
      parsed = JSON.parse(content);
    } catch (error) {
      console.error("Failed to parse OpenAI response", error, content);
      return NextResponse.json(
        { error: "OpenAI produced invalid JSON. Try again." },
        { status: 502 },
      );
    }

    let segments: ScriptSegment[] = Array.isArray(parsed?.narrationSegments)
      ? parsed.narrationSegments
      : [];

    segments = segments
      .filter(
        (segment: ScriptSegment) =>
          segment &&
          typeof segment.text === "string" &&
          Number.isFinite(Number(segment.start)) &&
          Number.isFinite(Number(segment.end)),
      )
      .map((segment: ScriptSegment) => ({
        text: segment.text.trim(),
        start: Number(segment.start),
        end: Number(segment.end),
      }))
      .filter((segment) => segment.text && segment.end > segment.start);

    if (!segments.length) {
      return NextResponse.json(
        { error: "Failed to generate a usable script." },
        { status: 502 },
      );
    }

    segments.sort((a, b) => a.start - b.start);

    // Normalize timings to cover the full duration exactly.
    const normalized: ScriptSegment[] = [];
    let caret = 0;
    for (const segment of segments) {
      const start = Math.max(caret, segment.start);
      const end = Math.min(duration, segment.end);
      if (end - start <= 0) {
        continue;
      }
      normalized.push({
        text: segment.text,
        start,
        end,
      });
      caret = end;
      if (caret >= duration) break;
    }

    if (caret < duration) {
      const lastText =
        normalized.at(-1)?.text ?? "Stay tuned for more in the next short!";
      normalized.push({
        text: lastText,
        start: caret,
        end: duration,
      });
    } else if (normalized.at(-1)?.end !== duration) {
      normalized[normalized.length - 1].end = duration;
    }

    normalized[0].start = 0;

    return NextResponse.json({ narrationSegments: normalized });
  } catch (error) {
    console.error("Script generation failed:", error);
    return NextResponse.json(
      { error: "Unexpected server error generating script." },
      { status: 500 },
    );
  }
}

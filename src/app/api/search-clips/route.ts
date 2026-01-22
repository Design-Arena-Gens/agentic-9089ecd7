import { NextResponse } from "next/server";

type SearchClipsPayload = {
  prompt?: string;
  duration?: number;
  resolution?: string;
};

type ClipCandidate = {
  id: string;
  source: "pexels" | "pixabay";
  url: string;
  preview: string;
  width: number;
  height: number;
  duration: number;
  photographer?: string;
};

const parseResolution = (resolution: string | undefined) => {
  if (!resolution) return { width: 1080, height: 1920 };
  const [w, h] = resolution.split("x").map((value) => Number(value));
  if (!w || !h) return { width: 1080, height: 1920 };
  return { width: w, height: h };
};

const fetchPexels = async (
  query: string,
  targetHeight: number,
): Promise<ClipCandidate[]> => {
  if (!process.env.PEXELS_API_KEY) return [];

  const url = new URL("https://api.pexels.com/videos/search");
  url.searchParams.set("query", query);
  url.searchParams.set("orientation", "portrait");
  url.searchParams.set("per_page", "12");

  const response = await fetch(url, {
    headers: {
      Authorization: process.env.PEXELS_API_KEY,
    },
    next: {
      revalidate: 60,
    },
  });

  if (!response.ok) {
    console.error("Failed to fetch Pexels videos", await response.text());
    return [];
  }

  const data = await response.json();
  const videos: ClipCandidate[] = [];

  for (const video of data.videos ?? []) {
    const files = (video.video_files ?? []) as Array<{
      height: number;
      width: number;
      link: string;
      quality: string;
    }>;

    const verticalFile = files
      .filter((file) => file.height >= file.width)
      .sort((a, b) => Math.abs(b.height - targetHeight) - Math.abs(a.height - targetHeight))
      .at(0);

    if (!verticalFile) continue;

    videos.push({
      id: `pexels-${video.id}`,
      source: "pexels",
      url: verticalFile.link,
      preview: video.image,
      width: verticalFile.width,
      height: verticalFile.height,
      duration: Number(video.duration ?? 0),
      photographer: video.user?.name,
    });
  }

  return videos;
};

const fetchPixabay = async (
  query: string,
  targetHeight: number,
): Promise<ClipCandidate[]> => {
  if (!process.env.PIXABAY_API_KEY) return [];

  const url = new URL("https://pixabay.com/api/videos/");
  url.searchParams.set("key", process.env.PIXABAY_API_KEY);
  url.searchParams.set("q", query);
  url.searchParams.set("video_type", "film");
  url.searchParams.set("per_page", "12");

  const response = await fetch(url, {
    next: {
      revalidate: 60,
    },
  });

  if (!response.ok) {
    console.error("Failed to fetch Pixabay videos", await response.text());
    return [];
  }

  const data = await response.json();
  const videos: ClipCandidate[] = [];

  for (const hit of data.hits ?? []) {
    const sources = Object.values(hit.videos ?? {}) as Array<{
      url: string;
      height: number;
      width: number;
      size: number;
    }>;

    const verticalFile = sources
      .filter((file) => file.height >= file.width)
      .sort((a, b) => Math.abs(b.height - targetHeight) - Math.abs(a.height - targetHeight))
      .at(0);

    if (!verticalFile) continue;

    videos.push({
      id: `pixabay-${hit.id}-${verticalFile.height}`,
      source: "pixabay",
      url: verticalFile.url,
      preview: hit.picture_id
        ? `https://i.vimeocdn.com/video/${hit.picture_id}_640x360.jpg`
        : hit.previewURL,
      width: verticalFile.width,
      height: verticalFile.height,
      duration: Number(hit.duration ?? 0),
      photographer: hit.user,
    });
  }

  return videos;
};

export async function POST(request: Request) {
  let body: SearchClipsPayload;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const prompt = body.prompt?.trim();
  const duration = Number(body.duration);
  const { height: targetHeight } = parseResolution(body.resolution);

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
    const missingKeys: string[] = [];
    if (!process.env.PEXELS_API_KEY) missingKeys.push("PEXELS_API_KEY");
    if (!process.env.PIXABAY_API_KEY) missingKeys.push("PIXABAY_API_KEY");

    const [pexels, pixabay] = await Promise.all([
      fetchPexels(prompt, targetHeight),
      fetchPixabay(prompt, targetHeight),
    ]);

    const combined = [...pexels, ...pixabay]
      .sort((a, b) => {
        // Prefer clips closer to the requested duration and with taller aspect ratios.
        const aspectScore = b.height / b.width - a.height / a.width;
        const durationScore = Math.abs(a.duration - duration) - Math.abs(b.duration - duration);
        return durationScore || aspectScore;
      })
      .slice(0, 12);

    if (!combined.length) {
      return NextResponse.json(
        {
          error: "No vertical footage found for this prompt.",
          missingKeys,
        },
        { status: 404 },
      );
    }

    return NextResponse.json({ clips: combined, missingKeys });
  } catch (error) {
    console.error("Failed to search footage:", error);
    return NextResponse.json(
      { error: "Unexpected error while searching footage." },
      { status: 500 },
    );
  }
}

'use client';

import Image from 'next/image';
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile as fetchRemoteFile } from '@ffmpeg/util';
import SpeechSynthesisRecorder from 'speech-synthesis-recorder';
import { build as buildSubs } from 'subsrt-ts';
import type { Caption } from 'subsrt-ts/dist/types/handler';

type ScriptSegment = {
  text: string;
  start: number;
  end: number;
};

type ClipCandidate = {
  id: string;
  source: 'pexels' | 'pixabay';
  url: string;
  preview: string;
  width: number;
  height: number;
  duration: number;
  photographer?: string;
};

type GenerateScriptResponse = {
  narrationSegments: ScriptSegment[];
};

type SearchClipsResponse = {
  clips: ClipCandidate[];
  missingKeys?: string[];
};

type ResolutionOption = {
  label: string;
  value: string;
};

const durationOptions = [
  { label: '15 seconds', value: 15 },
  { label: '30 seconds', value: 30 },
  { label: '60 seconds', value: 60 },
];

const resolutionOptions: ResolutionOption[] = [
  { label: '1080 x 1920 (Full HD)', value: '1080x1920' },
  { label: '720 x 1280 (HD)', value: '720x1280' },
];

const parseResolution = (resolution: string) => {
  const [w, h] = resolution.split('x').map((number) => Number(number));
  return {
    width: Number.isFinite(w) ? w : 1080,
    height: Number.isFinite(h) ? h : 1920,
  };
};

const humanizeSource = (source: ClipCandidate['source']) => {
  switch (source) {
    case 'pexels':
      return 'Pexels';
    case 'pixabay':
      return 'Pixabay';
    default:
      return source;
  }
};

const formatTimestamp = (seconds: number) => {
  const wholeSeconds = Math.floor(seconds);
  const minutes = Math.floor(wholeSeconds / 60);
  const remainingSeconds = wholeSeconds % 60;
  const millis = Math.round((seconds - wholeSeconds) * 1000);
  return `${minutes.toString().padStart(2, '0')}:${remainingSeconds
    .toString()
    .padStart(2, '0')}.${millis.toString().padStart(3, '0')}`;
};

const wrapLines = (text: string, maxChars = 36) => {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if ((current + ' ' + word).trim().length <= maxChars) {
      current = (current + ' ' + word).trim();
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines.join('\\N'); // `subtitles` filter uses \N for line breaks.
};

const createSubtitleSrt = (segments: ScriptSegment[]) => {
  const captions: Caption[] = segments.map((segment, index) => {
    const text = wrapLines(segment.text);
    const start = Math.round(segment.start * 1000);
    const end = Math.round(segment.end * 1000);
    return {
      type: 'caption',
      index: index + 1,
      start,
      end,
      duration: end - start,
      text,
      content: text.replace(/\\N/g, '\n'),
    };
  });

  return buildSubs(captions, { format: 'srt' });
};

const useSpeechVoices = () => {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.speechSynthesis) return;

    const load = () => {
      const available = window
        .speechSynthesis
        .getVoices()
        .filter((voice) => voice.lang?.toLowerCase().startsWith('en'));
      setVoices(available);
    };

    load();
    const handleVoicesChanged = () => load();
    window.speechSynthesis.addEventListener('voiceschanged', handleVoicesChanged);
    return () => {
      window.speechSynthesis.removeEventListener('voiceschanged', handleVoicesChanged);
    };
  }, []);

  return voices;
};

type FfmpegModule = Awaited<typeof import('@ffmpeg/ffmpeg')>;

const useFfmpeg = () => {
  const ffmpegRef = useRef<FFmpeg | null>(null);
  const moduleRef = useRef<FfmpegModule | null>(null);
  const modulePromiseRef = useRef<Promise<FfmpegModule> | null>(null);
  const loadPromiseRef = useRef<Promise<void> | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isReady, setIsReady] = useState(false);

  const loadModule = useCallback(async () => {
    if (moduleRef.current) {
      return moduleRef.current;
    }
    if (!modulePromiseRef.current) {
      modulePromiseRef.current = import('@ffmpeg/ffmpeg') as Promise<FfmpegModule>;
    }
    moduleRef.current = await modulePromiseRef.current;
    return moduleRef.current;
  }, []);

  const ensureLoaded = useCallback(async () => {
    const module = await loadModule();

    if (!ffmpegRef.current) {
      ffmpegRef.current = new module.FFmpeg();
    }

    if (!isReady) {
      if (!loadPromiseRef.current) {
        setIsLoading(true);
        loadPromiseRef.current = ffmpegRef.current
          .load()
          .then(() => {
            setIsReady(true);
          })
          .finally(() => {
            setIsLoading(false);
            loadPromiseRef.current = null;
          });
      }
      await loadPromiseRef.current;
    }

    return {
      ffmpeg: ffmpegRef.current,
    };
  }, [isReady, loadModule]);

  return { ensureLoaded, isLoading, isReady };
};

export default function Home() {
  const [prompt, setPrompt] = useState('');
  const [duration, setDuration] = useState<number>(30);
  const [resolution, setResolution] = useState(resolutionOptions[0].value);
  const voices = useSpeechVoices();
  const [voiceName, setVoiceName] = useState<string>('');

  const [script, setScript] = useState<ScriptSegment[] | null>(null);
  const [clips, setClips] = useState<ClipCandidate[]>([]);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [missingFootageKeys, setMissingFootageKeys] = useState<string[]>([]);

  const [statusLog, setStatusLog] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isPlanning, setIsPlanning] = useState(false);
  const [isRendering, setIsRendering] = useState(false);
  const [renderUrl, setRenderUrl] = useState<string | null>(null);
  const [subtitleSrt, setSubtitleSrt] = useState<string | null>(null);

  const { ensureLoaded, isLoading: isFfmpegLoading, isReady: isFfmpegReady } = useFfmpeg();
  const fontLoadedRef = useRef(false);

  useEffect(() => {
    if (!voiceName && voices.length) {
      setVoiceName(voices[0].name);
    }
  }, [voiceName, voices]);

  const pushStatus = useCallback((message: string) => {
    setStatusLog((log) => [...log, `${new Date().toLocaleTimeString()} — ${message}`]);
  }, []);

  const selectedClip = useMemo(
    () => clips.find((clip) => clip.id === selectedClipId) ?? null,
    [clips, selectedClipId],
  );

  const handlePlan = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!prompt.trim()) {
        setError('Please describe the short you want to create.');
        return;
      }
      if (!voiceName) {
        setError('Select a voice before generating.');
        return;
      }

      setIsPlanning(true);
      setError(null);
      setStatusLog([]);
      setRenderUrl(null);
      setClips([]);
      setScript(null);
      setSubtitleSrt(null);
      setMissingFootageKeys([]);

      try {
        pushStatus('Generating voiceover script with AI…');
        const scriptResponse = await fetch('/api/generate-script', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            prompt,
            duration,
          }),
        });

        if (!scriptResponse.ok) {
          const { error: message } = await scriptResponse.json();
          throw new Error(message ?? 'Script generation failed.');
        }

        const scriptPayload = (await scriptResponse.json()) as GenerateScriptResponse;
        setScript(scriptPayload.narrationSegments);
        pushStatus('Script ready. Searching for vertical stock footage…');

        const footageResponse = await fetch('/api/search-clips', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            prompt,
            duration,
            resolution,
          }),
        });

        if (!footageResponse.ok) {
          const payload = await footageResponse.json();
          if (payload?.missingKeys?.length) {
            setMissingFootageKeys(payload.missingKeys);
          }
          throw new Error(payload?.error ?? 'Unable to find matching footage.');
        }

        const footagePayload = (await footageResponse.json()) as SearchClipsResponse;
        setMissingFootageKeys(footagePayload.missingKeys ?? []);
        setClips(footagePayload.clips);
        setSelectedClipId(footagePayload.clips[0]?.id ?? null);
        pushStatus('Found footage candidates. Review and render when ready.');
      } catch (err) {
        console.error(err);
        setError(err instanceof Error ? err.message : 'Unexpected error planning video.');
      } finally {
        setIsPlanning(false);
      }
    },
    [duration, prompt, resolution, voiceName, pushStatus],
  );

  const renderVideo = useCallback(async () => {
    if (!script || !selectedClip) {
      setError('Generate a script and select footage first.');
      return;
    }
    if (!voiceName) {
      setError('Select a voice to synthesize narration.');
      return;
    }

    setIsRendering(true);
    setError(null);
    setRenderUrl(null);
    setStatusLog([]);

    try {
      const narrationText = script.map((segment) => segment.text).join(' ');
      pushStatus('Synthesizing narration with Web Speech API (allow audio recording)…');
      const tts = new SpeechSynthesisRecorder({
        text: narrationText,
        utteranceOptions: {
          voice: voiceName,
          lang: 'en-US',
          rate: 1,
        },
      });

      const ttsResult = await tts.start();
      const { data: audioBlob } = await ttsResult.blob();
      ttsResult.audioNode.style.display = 'none';
      ttsResult.audioNode.remove();

      const audioBytes = new Uint8Array(await audioBlob.arrayBuffer());
      pushStatus('Narration captured. Preparing subtitles…');

      const srt = createSubtitleSrt(script);
      setSubtitleSrt(srt);

      const { width: targetWidth, height: targetHeight } = parseResolution(resolution);
      const fontSize = targetHeight >= 1920 ? 54 : 42;

      pushStatus('Loading FFmpeg.wasm (first run may take a moment)…');
      const { ffmpeg } = await ensureLoaded();
      if (!ffmpeg) {
        throw new Error('FFmpeg failed to initialize.');
      }

      pushStatus('Fetching stock footage…');
      const videoBytes = await fetchRemoteFile(selectedClip.url);

      const cleanupTargets = ['input.mp4', 'voice.webm', 'subs.srt', 'output.mp4'];
      await Promise.all(
        cleanupTargets.map(async (target) => {
          try {
            await ffmpeg.deleteFile(target);
          } catch {
            // ignore if file does not exist
          }
        }),
      );

      await ffmpeg.writeFile('input.mp4', videoBytes);
      await ffmpeg.writeFile('voice.webm', audioBytes);
      await ffmpeg.writeFile('subs.srt', new TextEncoder().encode(srt.replace(/\n/g, '\r\n')));

      if (!fontLoadedRef.current) {
        try {
          await ffmpeg.createDir('fonts');
        } catch {
          // directory may already exist
        }
        const fontResponse = await fetch('/fonts/Inter-Regular.ttf');
        const fontData = new Uint8Array(await fontResponse.arrayBuffer());
        await ffmpeg.writeFile('fonts/Inter-Regular.ttf', fontData);
        fontLoadedRef.current = true;
      }

      const filterChain = [
        `scale=${targetWidth}:${targetHeight}:force_original_aspect_ratio=decrease`,
        `pad=${targetWidth}:${targetHeight}:(ow-iw)/2:(oh-ih)/2`,
        'format=yuv420p',
        `subtitles=subs.srt:fontsdir=fonts:force_style='FontName=Inter,FontSize=${fontSize},OutlineColour=&H60000000,BorderStyle=3,Alignment=2'`,
      ].join(',');

      pushStatus('Compositing video, audio, and burned-in subtitles…');
      await ffmpeg.exec([
        '-i',
        'input.mp4',
        '-i',
        'voice.webm',
        '-vf',
        filterChain,
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        '-r',
        '30',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-c:a',
        'aac',
        '-shortest',
        '-t',
        String(duration),
        'output.mp4',
      ]);

      const outputData = (await ffmpeg.readFile('output.mp4')) as Uint8Array;
      const outputBuffer = outputData.buffer.slice(
        outputData.byteOffset,
        outputData.byteOffset + outputData.byteLength,
      );
      const finalUrl = URL.createObjectURL(
        new Blob([outputBuffer as ArrayBuffer], { type: 'video/mp4' }),
      );
      setRenderUrl(finalUrl);
      pushStatus('Render complete. Download or preview below.');

      await Promise.all(
        cleanupTargets.map(async (target) => {
          try {
            await ffmpeg.deleteFile(target);
          } catch {
            // noop
          }
        }),
      );
    } catch (err) {
      console.error(err);
      setError(err instanceof Error ? err.message : 'Rendering failed.');
    } finally {
      setIsRendering(false);
    }
  }, [duration, ensureLoaded, pushStatus, resolution, script, selectedClip, voiceName]);

  useEffect(() => {
    return () => {
      if (renderUrl) {
        URL.revokeObjectURL(renderUrl);
      }
    };
  }, [renderUrl]);

  return (
    <div className="min-h-screen bg-slate-950 bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 text-slate-100">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-10 px-6 py-12 lg:flex-row">
        <section className="w-full rounded-3xl border border-white/10 bg-slate-900/70 p-8 shadow-2xl backdrop-blur">
          <h1 className="text-3xl font-semibold tracking-tight text-white sm:text-4xl">
            Shorts Studio
          </h1>
          <p className="mt-2 text-sm text-slate-300">
            Describe the story you want, choose a runtime, pick a voice, and let the pipeline
            craft a vertical short with narration, footage, and burned-in captions.
          </p>
          <form onSubmit={handlePlan} className="mt-8 space-y-6">
            <div>
              <label htmlFor="prompt" className="block text-sm font-medium text-slate-200">
                Creative prompt
              </label>
              <textarea
                id="prompt"
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                placeholder="Example: Create a motivational workout video about morning discipline."
                className="mt-2 h-32 w-full resize-none rounded-xl border border-white/10 bg-slate-950/60 px-4 py-3 text-sm text-white placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-400/40"
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-2 block text-sm font-medium text-slate-200">
                  Duration
                </label>
                <div className="flex gap-2">
                  {durationOptions.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() => setDuration(option.value)}
                      className={`flex-1 rounded-xl border px-3 py-2 text-sm font-medium transition ${
                        duration === option.value
                          ? 'border-indigo-400 bg-indigo-500/20 text-indigo-200'
                          : 'border-white/10 bg-slate-950/60 text-slate-200 hover:border-white/20'
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="mb-2 block text-sm font-medium text-slate-200">
                  Resolution
                </label>
                <select
                  value={resolution}
                  onChange={(event) => setResolution(event.target.value)}
                  className="w-full rounded-xl border border-white/10 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-400/40"
                >
                  {resolutionOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-2 block text-sm font-medium text-slate-200">
                  Narration voice
                </label>
                <select
                  value={voiceName}
                  onChange={(event) => setVoiceName(event.target.value)}
                  className="w-full rounded-xl border border-white/10 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-400/40"
                  disabled={!voices.length}
                >
                  {voices.length ? (
                    voices.map((voice) => (
                      <option key={voice.name} value={voice.name}>
                        {voice.name} — {voice.lang}
                      </option>
                    ))
                  ) : (
                    <option value="">Loading browser voices…</option>
                  )}
                </select>
                <p className="mt-1 text-xs text-slate-400">
                  Voices come from the browser&apos;s Web Speech API.
                </p>
              </div>
            </div>
            <button
              type="submit"
              disabled={isPlanning || !prompt.trim()}
              className="inline-flex items-center justify-center rounded-xl bg-indigo-500 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-indigo-500/40 transition hover:bg-indigo-400 disabled:cursor-not-allowed disabled:bg-indigo-800"
            >
              {isPlanning ? 'Working…' : 'Generate script & footage plan'}
            </button>
          </form>

          {error && (
            <div className="mt-6 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
              {error}
            </div>
          )}

          {statusLog.length > 0 && (
            <div className="mt-6 space-y-2 rounded-xl border border-white/10 bg-slate-950/40 p-4 text-xs text-slate-300">
              {statusLog.map((entry, index) => (
                <p key={index}>{entry}</p>
              ))}
            </div>
          )}

          {missingFootageKeys.length > 0 && (
            <div className="mt-6 rounded-xl border border-yellow-500/30 bg-yellow-500/10 px-4 py-3 text-xs text-yellow-100">
              Add the following API keys to enable stock footage search: {missingFootageKeys.join(', ')}.
            </div>
          )}
        </section>

        <section className="w-full space-y-6 lg:max-w-xl">
          {script && (
            <div className="rounded-3xl border border-white/10 bg-slate-900/60 p-6">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold text-white">Narration beats</h2>
                <span className="rounded-full bg-indigo-500/20 px-3 py-1 text-xs font-medium text-indigo-200">
                  {duration}s total
                </span>
              </div>
              <ol className="mt-4 space-y-4 text-sm text-slate-200">
                {script.map((segment, index) => (
                  <li key={index} className="rounded-2xl border border-white/5 bg-slate-950/40 p-4">
                    <div className="flex items-center justify-between text-xs uppercase tracking-wide text-slate-400">
                      <span>Beat {index + 1}</span>
                      <span>
                        {formatTimestamp(segment.start)} → {formatTimestamp(segment.end)}
                      </span>
                    </div>
                    <p className="mt-2 font-medium text-slate-100">{segment.text}</p>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {clips.length > 0 && (
            <div className="rounded-3xl border border-white/10 bg-slate-900/60 p-6">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold text-white">Footage matches</h2>
                <span className="text-xs text-slate-400">
                  Select the clip you want to use as the base layer.
                </span>
              </div>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                {clips.map((clip) => (
                  <button
                    key={clip.id}
                    type="button"
                    onClick={() => setSelectedClipId(clip.id)}
                    className={`group overflow-hidden rounded-2xl border text-left transition ${
                      selectedClipId === clip.id
                        ? 'border-indigo-400 bg-indigo-500/15'
                        : 'border-white/5 bg-slate-950/30 hover:border-white/20'
                    }`}
                  >
                    <div className="relative aspect-[9/16] w-full overflow-hidden">
                      <Image
                        src={clip.preview}
                        alt={`Preview from ${humanizeSource(clip.source)}`}
                        fill
                        className="object-cover transition group-hover:scale-105"
                        sizes="(min-width: 1024px) 45vw, 100vw"
                        priority={false}
                      />
                      <span className="absolute left-2 top-2 rounded-full bg-black/60 px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-white">
                        {humanizeSource(clip.source)}
                      </span>
                      <span className="absolute bottom-2 right-2 rounded-full bg-black/60 px-2 py-1 text-[10px] font-medium text-white">
                        {clip.duration.toFixed(1)}s
                      </span>
                    </div>
                    <div className="px-4 py-3 text-xs text-slate-200">
                      <p className="font-semibold">
                        {clip.width}×{clip.height}
                      </p>
                      {clip.photographer && (
                        <p className="mt-1 text-slate-400">By {clip.photographer}</p>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {script && selectedClip && (
            <div className="rounded-3xl border border-indigo-400/40 bg-slate-900/80 p-6 shadow-xl shadow-indigo-500/10">
              <h2 className="text-lg font-semibold text-white">Render</h2>
              <p className="mt-2 text-sm text-slate-300">
                The browser will synthesize the narration, download footage, and render everything
                with FFmpeg.wasm. This may take a few minutes for longer clips.
              </p>
              <button
                onClick={renderVideo}
                disabled={isRendering || isPlanning || (!isFfmpegReady && isFfmpegLoading)}
                className="mt-4 inline-flex w-full items-center justify-center rounded-xl bg-emerald-500 px-6 py-3 text-sm font-semibold text-emerald-50 shadow-lg shadow-emerald-500/40 transition hover:bg-emerald-400 disabled:cursor-wait disabled:bg-emerald-700"
              >
                {isRendering ? 'Rendering…' : 'Render final short'}
              </button>
              {(!isFfmpegReady || isFfmpegLoading) && (
                <p className="mt-2 text-xs text-slate-400">
                  FFmpeg.wasm core is loading in the background…
                </p>
              )}
            </div>
          )}

          {renderUrl && (
            <div className="rounded-3xl border border-emerald-400/40 bg-slate-900/70 p-6">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold text-white">Final short</h2>
                <a
                  href={renderUrl}
                  download="shorts-masterpiece.mp4"
                  className="rounded-full bg-emerald-500/20 px-4 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-400/30"
                >
                  Download MP4
                </a>
              </div>
              <video
                controls
                src={renderUrl}
                className="mt-4 w-full rounded-2xl border border-white/5 bg-black"
                playsInline
              />
            </div>
          )}

          {subtitleSrt && (
            <div className="rounded-3xl border border-white/10 bg-slate-900/70 p-6">
              <h2 className="text-lg font-semibold text-white">Subtitle file (SRT)</h2>
              <pre className="mt-4 max-h-48 overflow-auto rounded-2xl bg-black/60 p-4 text-[11px] leading-relaxed text-slate-200">
                {subtitleSrt}
              </pre>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

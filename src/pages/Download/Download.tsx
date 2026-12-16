import { useState, useEffect, useRef, useMemo } from 'react';
import Hint from '@/components/Hint';
import { useNavigate } from 'react-router-dom';
import SplitText from '../../components/SplitText';
import { cn } from '@/lib/utils';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { invoke } from '@tauri-apps/api/core';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { Store } from '@tauri-apps/plugin-store';
import { open } from '@tauri-apps/plugin-dialog';
import { downloadDir } from '@tauri-apps/api/path';
import { History, ChevronDown, FolderOpen, X, Link2, AudioWaveform, SquarePlay, Loader2 } from 'lucide-react';
import { friendlyError, toastYtdlpError } from '@/lib/ytdlp-errors';
import { toast } from 'sonner';
import {
  siYoutube, siSoundcloud, siTiktok, siInstagram, siX, siReddit, siTwitch, siBandcamp,
  siVimeo, siFacebook, siBilibili, siBluesky, siTumblr, type SimpleIcon,
} from 'simple-icons';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from '@/components/ui/dropdown-menu';
import happyCat from '../../assets/happyCat.webm';
import Honker from '@/components/Honker';
import BrandIcon from '@/components/BrandIcon';
import { useDownloadQueue, type Job, type Mode } from '@/components/download-queue';

interface YtDlpFormat {
  format_id: string;
  height: number | null;
  width: number | null;
  ext: string;
  format_note: string | null;
  vcodec: string;
  acodec: string;
  filesize: number | null;
  filesize_approx: number | null;
  fps: number | null;
}

// not every site provides every field
interface YtDlpVideoInfo {
  title?: string;
  thumbnail?: string;
  duration_string?: string;
  formats: YtDlpFormat[];
}

// youtube/soundcloud get link cleanup; anything else goes straight to yt-dlp
type Platform = 'youtube' | 'soundcloud' | 'other' | null;

const MODE_LABELS: Record<Mode, string> = {
  video: 'video + audio',
  videoonly: 'video only',
  audio: 'audio only',
};

const AUDIO_OPTIONS = [
  { id: 'audio-320k', label: '320 kbps (best)' },
  { id: 'audio-256k', label: '256 kbps (high)' },
  { id: 'audio-192k', label: '192 kbps (medium)' },
  { id: 'audio-128k', label: '128 kbps (standard)' },
];

const VIDEO_TYPES = ['mp4', 'mkv', 'webm'];
const AUDIO_TYPES = ['mp3', 'm4a', 'opus', 'flac', 'wav'];
const LOSSLESS = ['flac', 'wav'];

// logos for well-known sites, matched by domain; unknown sites get a generic link icon
const SITE_ICONS: [string, SimpleIcon][] = [
  ['youtube.com', siYoutube], ['youtu.be', siYoutube], ['soundcloud.com', siSoundcloud],
  ['tiktok.com', siTiktok], ['instagram.com', siInstagram], ['x.com', siX], ['twitter.com', siX],
  ['reddit.com', siReddit], ['redd.it', siReddit], ['twitch.tv', siTwitch], ['bandcamp.com', siBandcamp],
  ['vimeo.com', siVimeo], ['facebook.com', siFacebook], ['fb.watch', siFacebook],
  ['bilibili.com', siBilibili], ['bsky.app', siBluesky], ['tumblr.com', siTumblr],
];

// accepts links with or without https://; only http(s) with a real-looking host
const parseLink = (raw: string): URL | null => {
  const t = raw.trim();
  if (!t || /\s/.test(t)) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : 'https://' + t);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname.includes('.') ? url : null;
  } catch {
    return null;
  }
};

const siteIcon = (url: URL | null) => {
  const host = url?.hostname.toLowerCase();
  return host ? SITE_ICONS.find(([d]) => host === d || host.endsWith('.' + d))?.[1] : undefined;
};

const YOUTUBE_REGEX = /^(https?:\/\/)?((www|m|music|gaming)\.)?(youtube\.com\/(watch\?|shorts\/|live\/|v\/|embed\/)|youtu\.be\/).+$/;
const SOUNDCLOUD_REGEX = /^(https?:\/\/)?(((www|m)\.)?soundcloud\.com|on\.soundcloud\.com)\/.+$/;

const detectPlatform = (raw: string): Platform => {
  const t = raw.trim();
  if (YOUTUBE_REGEX.test(t) || t.includes('youtube.com') || t.includes('youtu.be')) return 'youtube';
  if (SOUNDCLOUD_REGEX.test(t) || t.includes('soundcloud.com')) return 'soundcloud';
  return parseLink(t) ? 'other' : null;
};

const extractResolutions = (formats: YtDlpFormat[], webmOnly = false) => {
  const resolutionsMap = new Map<number, YtDlpFormat>();
  formats.forEach(f => {
    // webm only accepts vp9/av1 video
    if (webmOnly && !/^(vp0?9|av01)/.test(f.vcodec)) return;
    if (f.height && f.vcodec !== 'none') {
      const existing = resolutionsMap.get(f.height);
      if (!existing || (f.filesize || f.filesize_approx || 0) > (existing.filesize || existing.filesize_approx || 0)) {
        resolutionsMap.set(f.height, f);
      }
    }
  });
  return Array.from(resolutionsMap.values()).sort((a, b) => (b.height || 0) - (a.height || 0));
};

const videoLabel = (f: YtDlpFormat) => {
  const size = f.filesize || f.filesize_approx;
  return [
    `${f.height}p`,
    f.ext,
    f.fps ? `${f.fps}fps` : null,
    size ? `~${Math.round(size / 1024 / 1024)} MB` : null,
  ].filter(Boolean).join(' · ');
};

const sanitizeAndValidateUrl = (rawUrl: string): { isValid: boolean; sanitizedUrl: string; error?: string } => {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { isValid: false, sanitizedUrl: trimmed };

  const platform = detectPlatform(trimmed);
  if (!platform) {
    return { isValid: false, sanitizedUrl: trimmed, error: "that doesn't look like a link." };
  }
  if (platform === 'other') {
    return { isValid: true, sanitizedUrl: parseLink(trimmed)!.toString() };
  }

  const toUrl = () => new URL(/^https?:\/\//i.test(trimmed) ? trimmed : 'https://' + trimmed);

  if (platform === 'youtube') {
    if (['/playlist', '/channel/', '/c/', '/user/', '/@'].some(p => trimmed.includes(p))) {
      return { isValid: false, sanitizedUrl: trimmed, error: 'playlists and channels are not supported. please enter a single video link.' };
    }
    try {
      const url = toUrl();
      if (url.pathname.includes('/watch')) {
        const videoId = url.searchParams.get('v');
        if (!videoId) {
          return { isValid: false, sanitizedUrl: trimmed, error: 'playlist links are not supported. please enter a single video link.' };
        }
        const cleanUrl = new URL(url.origin + url.pathname);
        cleanUrl.searchParams.set('v', videoId);
        const time = url.searchParams.get('t');
        if (time) cleanUrl.searchParams.set('t', time);
        return { isValid: true, sanitizedUrl: cleanUrl.toString() };
      }
      url.searchParams.delete('list');
      url.searchParams.delete('index');
      url.searchParams.delete('playnext');
      return { isValid: true, sanitizedUrl: url.toString() };
    } catch {
      return { isValid: false, sanitizedUrl: trimmed, error: 'invalid URL format.' };
    }
  }

  try {
    const url = toUrl();
    if (url.hostname === 'on.soundcloud.com' || url.hostname.endsWith('.on.soundcloud.com')) {
      return { isValid: true, sanitizedUrl: new URL(url.origin + url.pathname).toString() };
    }
    const segments = url.pathname.split('/').filter(Boolean);
    if (segments.length !== 2) {
      return { isValid: false, sanitizedUrl: trimmed, error: 'soundcloud playlists, albums, sets, and profiles are not supported. please enter a single track link.' };
    }
    const reservedWords = ['sets', 'stations', 'likes', 'tracks', 'albums', 'playlists', 'reposts', 'comments', 'groups', 'messages', 'popular', 'you'];
    if (reservedWords.includes(segments[1].toLowerCase()) || reservedWords.includes(segments[0].toLowerCase())) {
      return { isValid: false, sanitizedUrl: trimmed, error: 'please enter a single track link.' };
    }
    return { isValid: true, sanitizedUrl: new URL(url.origin + url.pathname).toString() };
  } catch {
    return { isValid: false, sanitizedUrl: trimmed, error: 'invalid SoundCloud URL.' };
  }
};

const panel = 'rounded-xl border bg-background/60 backdrop-blur-sm';

// status text while yt-dlp looks up a link; moves along so a slow site doesn't look frozen
function GrabbingInfo({ site }: { site: string }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setElapsed((t) => t + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const message =
    elapsed < 2 ? `grabbing info from ${site}…`
    : elapsed < 4 ? 'finding the best qualities…'
    : elapsed < 8 ? 'almost there…'
    : 'still working, some sites are slow…';
  return (
    <div className="flex flex-1 items-center gap-2 text-sm text-muted-foreground">
      <Loader2 className="size-4 shrink-0 animate-spin" />
      <span key={message} className="animate-in fade-in slide-in-from-bottom-1 duration-300">{message}</span>
    </div>
  );
}

function QueueItem({ job, onCancel, onRemove }: { job: Job; onCancel: () => void; onRemove: () => void }) {
  const navigate = useNavigate();
  const active = job.status === 'queued' || job.status === 'downloading';
  return (
    <li className="flex items-center gap-3 rounded-lg p-2">
      {job.thumbnail ? (
        <img src={job.thumbnail} alt="" className="h-10 w-16 shrink-0 rounded-md border bg-muted object-cover" />
      ) : (
        <div className="h-10 w-16 shrink-0 rounded-md border bg-muted" />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <Hint label={job.title}>
          <p className="truncate text-sm">{job.title}</p>
        </Hint>
        {job.status === 'downloading' ? (
          <div className="flex items-center gap-2">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-150 ease-out"
                style={{ width: `${job.progress}%` }}
              />
            </div>
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {job.progress.toFixed(0)}%{job.speed && ` · ${job.speed}`}{job.eta && ` · ${job.eta}`}
            </span>
          </div>
        ) : (
          <Hint label={job.error}>
          <p className={cn('truncate text-[11px]', job.status === 'error' ? 'text-destructive' : 'text-muted-foreground')}>
            {job.status === 'queued' && `waiting · .${job.fileType}`}
            {job.status === 'cancelled' && 'cancelled'}
            {job.status === 'error' && friendlyError(job.error ?? '')}
            {job.status === 'done' && (
              <>
                saved as .{job.fileType}
                {job.filePath && (
                  <>
                    {' · '}
                    <button onClick={() => revealItemInDir(job.filePath!)} className="underline underline-offset-2 hover:text-foreground">
                      show in folder
                    </button>
                  </>
                )}
              </>
            )}
          </p>
          </Hint>
        )}
      </div>
      {job.status === 'done' && job.filePath && (job.mode === 'audio' ? (
        <Hint label="trim, fix the volume, or split it into separate sounds">
          <Button
            size="sm"
            onClick={() => navigate(`/editor?file=${encodeURIComponent(job.filePath!)}`)}
            className="h-7 shrink-0 gap-1.5 px-2.5 text-xs"
          >
            <AudioWaveform className="size-3.5" /> edit audio
          </Button>
        </Hint>
      ) : (
        <Hint label="cut out just the part you want">
          <Button
            size="sm"
            onClick={() => navigate(`/video-editor?file=${encodeURIComponent(job.filePath!)}`)}
            className="h-7 shrink-0 gap-1.5 px-2.5 text-xs"
          >
            <SquarePlay className="size-3.5" /> edit video
          </Button>
        </Hint>
      ))}
      <Hint label={active ? 'cancel' : 'remove'}>
        <Button
          variant="ghost"
          size="icon"
          onClick={active ? onCancel : onRemove}
          aria-label={active ? 'cancel' : 'remove'}
          className="size-7 shrink-0 text-muted-foreground"
        >
          <X className="size-4" />
        </Button>
      </Hint>
    </li>
  );
}

export default function Download() {
  const navigate = useNavigate();
  const [link, setLink] = useState('');
  const [format, setFormat] = useState<Mode>('video');
  const [downloadPath, setDownloadPath] = useState<string | null>(null);
  const [pathHistory, setPathHistory] = useState<string[]>([]);
  const [store, setStore] = useState<Store | null>(null);
  const [videoInfo, setVideoInfo] = useState<YtDlpVideoInfo | null>(null);
  const [loadingInfo, setLoadingInfo] = useState(false);
  const [selectedFormatId, setSelectedFormatId] = useState('');
  const [videoType, setVideoType] = useState('mp4');
  const [audioType, setAudioType] = useState('mp3');

  const { isValid: isValidLink, sanitizedUrl, error: validationError } = sanitizeAndValidateUrl(link);
  const platform = detectPlatform(link);
  const linkIcon = siteIcon(parseLink(link));
  // soundcloud, or any source yt-dlp found no video for (bandcamp, podcasts, ...)
  const audioOnlySource = platform === 'soundcloud' || (!!videoInfo && extractResolutions(videoInfo.formats).length === 0);
  const isDownloadDisabled = loadingInfo || !isValidLink || !videoInfo;
  const { jobs, enqueue, cancel, remove, clearFinished } = useDownloadQueue();
  const hasFinished = jobs.some(j => j.status !== 'queued' && j.status !== 'downloading');
  const resolutions = useMemo(
    () => (videoInfo ? extractResolutions(videoInfo.formats, videoType === 'webm') : []),
    [videoInfo, videoType]
  );
  const fileType = format === 'audio' ? audioType : videoType;
  const showQuality = format !== 'audio' || !LOSSLESS.includes(audioType);

  const qualityOptions = format === 'audio'
    ? AUDIO_OPTIONS
    : resolutions.map(f => ({ id: f.format_id, label: videoLabel(f) }));
  const selectedQualityLabel = qualityOptions.find(o => o.id === selectedFormatId)?.label ?? 'select quality';

  const handleFormatChange = (newFormat: Mode) => {
    setFormat(newFormat);
    if (newFormat === 'audio') setSelectedFormatId('audio-320k');
    else setSelectedFormatId(resolutions[0]?.format_id ?? '');
  };

  useEffect(() => {
    if (format !== 'audio' && videoInfo && !resolutions.some(r => r.format_id === selectedFormatId)) {
      setSelectedFormatId(resolutions[0]?.format_id ?? '');
    }
  }, [resolutions]);

  const handleFileTypeChange = async (type: string) => {
    const key = format === 'audio' ? 'audioType' : 'videoType';
    (format === 'audio' ? setAudioType : setVideoType)(type);
    await store?.set(key, type);
    await store?.save();
  };

  // soundcloud is audio-only
  useEffect(() => {
    if (audioOnlySource && format !== 'audio') handleFormatChange('audio');
  }, [link, audioOnlySource, format]);

  // load download path, history and cookies setting
  useEffect(() => {
    const load = async () => {
      const newStore = await Store.load('settings.json');
      setStore(newStore);
      let savedPath = await newStore.get<string>('downloadPath');
      if (!savedPath) {
        savedPath = await downloadDir();
        await newStore.set('downloadPath', savedPath);
      }
      setDownloadPath(savedPath);

      let history = (await newStore.get<string[]>('pathHistory') || []).filter(Boolean);
      if (savedPath && !history.includes(savedPath)) {
        history = [savedPath, ...history].slice(0, 5);
        await newStore.set('pathHistory', history);
      }
      setPathHistory(history);
      setVideoType(await newStore.get<string>('videoType') || 'mp4');
      setAudioType(await newStore.get<string>('audioType') || 'mp3');
      await newStore.save();
    };
    load();
  }, []);

  const saveDownloadPath = async (path: string, message: string) => {
    if (!store) return;
    setDownloadPath(path);
    const history = [path, ...pathHistory.filter(p => p !== path)].slice(0, 5);
    setPathHistory(history);
    await store.set('downloadPath', path);
    await store.set('pathHistory', history);
    await store.save();
    toast.success(message);
  };

  const handleBrowse = async () => {
    try {
      const selected = await open({ directory: true, multiple: false });
      if (selected) await saveDownloadPath(selected, 'download path saved!');
    } catch (error) {
      console.error('Browse error:', error);
      toast.error('failed to select download path: ' + String(error));
    }
  };

  // keep latest format for the async fetch below
  const formatRef = useRef(format);
  useEffect(() => {
    formatRef.current = format;
  }, [format]);

  const getCookieArgs = async () => {
    const activeStore = store || await Store.load('settings.json');
    const browser = await activeStore.get<string>('cookiesBrowser') || 'none';
    const file = await activeStore.get<string>('cookiesFilePath') || null;
    return {
      cookiesBrowser: browser === 'none' ? null : browser,
      cookiesFile: browser === 'custom' ? file : null,
    };
  };

  // fetch media info when the link changes (debounced)
  useEffect(() => {
    if (!isValidLink) {
      setVideoInfo(null);
      setSelectedFormatId('');
      setLoadingInfo(false);
      return;
    }
    const fetchInfo = async () => {
      setLoadingInfo(true);
      setVideoInfo(null);
      setSelectedFormatId('');
      try {
        const { cookiesBrowser, cookiesFile } = await getCookieArgs();
        const result = await invoke('get_video_info', { url: sanitizedUrl, cookiesBrowser, cookiesFile });
        const parsed: YtDlpVideoInfo = JSON.parse(String(result));
        parsed.formats ??= [];
        setVideoInfo(parsed);
        setSelectedFormatId(
          formatRef.current === 'audio' ? 'audio-320k' : extractResolutions(parsed.formats)[0]?.format_id ?? ''
        );
      } catch (error) {
        console.error('Failed to get video info:', error);
        toastYtdlpError('failed to fetch video options', error, () => navigate('/settings'));
      } finally {
        setLoadingInfo(false);
      }
    };
    const timeoutId = setTimeout(fetchInfo, 600);
    return () => clearTimeout(timeoutId);
  }, [link, isValidLink, sanitizedUrl]);

  const handleDownload = () => {
    if (!isValidLink || !videoInfo) {
      toast.error(validationError || 'please enter a valid link');
      return;
    }
    enqueue({
      url: sanitizedUrl,
      title: videoInfo.title || sanitizedUrl,
      thumbnail: videoInfo.thumbnail ?? '',
      mode: format,
      format: format === 'audio' ? (selectedFormatId || 'audio-320k') : (selectedFormatId || 'video'),
      fileType,
      downloadPath,
    });
    setLink('');
  };

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-8 pb-10 pt-6">
      <div className="flex items-center gap-3">
        <SplitText
          text="start downloading!"
          tag="h1"
          className="w-fit rounded-md bg-background/25 px-2 py-0.5 text-4xl tracking-tight backdrop-blur-sm"
          delay={15}
          duration={0.6}
          ease="power3.out"
          splitType="chars"
          from={{ opacity: 0, y: 40 }}
          to={{ opacity: 1, y: 0 }}
          textAlign="left"
        />
        <Honker>
          <video src={happyCat} autoPlay loop muted playsInline className="size-16 rounded-2xl object-cover" />
        </Honker>
      </div>

      {/* link + format + quality */}
      <section className={cn(panel, 'flex flex-col gap-3 p-4')}>
        <div className="flex gap-2">
          <div className="relative flex flex-1 items-center">
            {platform && (
              <span className="pointer-events-none absolute left-3.5 animate-in zoom-in-75 duration-200">
                {linkIcon ? <BrandIcon icon={linkIcon} /> : <Link2 className="size-5 text-muted-foreground" />}
              </span>
            )}
            <Input
              type="text"
              placeholder="paste a link from youtube, tiktok, instagram, and more"
              value={link}
              onChange={(e) => setLink(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !isDownloadDisabled) handleDownload();
              }}
              autoFocus
              className={cn('h-11 bg-background/70', platform ? 'pl-11' : 'pl-4')}
            />
          </div>
          <Button onClick={handleDownload} disabled={isDownloadDisabled} className="h-11 px-6">
            download
          </Button>
        </div>

        {link.trim() !== '' && !isValidLink && (
          <p className="text-xs text-destructive">{validationError}</p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative grid grid-cols-3 rounded-lg border bg-muted/50 p-0.5">
            {/* sliding highlight; equal-width columns so it can move by its own width */}
            <span
              aria-hidden
              className="absolute inset-y-0.5 left-0.5 w-[calc((100%-4px)/3)] rounded-md bg-foreground shadow-sm transition-transform duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)]"
              style={{ transform: `translateX(${(Object.keys(MODE_LABELS) as Mode[]).indexOf(format) * 100}%)` }}
            />
            {(Object.keys(MODE_LABELS) as Mode[]).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => handleFormatChange(f)}
                disabled={f !== 'audio' && audioOnlySource}
                className={cn(
                  'relative z-10 rounded-md px-3 py-1.5 text-xs transition-colors duration-200 active:scale-95 disabled:opacity-40',
                  format === f ? 'text-background' : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {MODE_LABELS[f]}
              </button>
            ))}
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className="h-8 gap-1.5 bg-background/70 text-xs">
                .{fileType}
                <ChevronDown className="size-3.5 opacity-60" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuLabel className="text-[11px] text-muted-foreground">file type</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={fileType} onValueChange={handleFileTypeChange}>
                {(format === 'audio' ? AUDIO_TYPES : VIDEO_TYPES).map((t) => (
                  <DropdownMenuRadioItem key={t} value={t} className="text-xs">
                    {t}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>

          {videoInfo && !loadingInfo && showQuality && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="h-8 gap-1.5 bg-background/70 text-xs">
                  {selectedQualityLabel}
                  <ChevronDown className="size-3.5 opacity-60" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-56">
                <DropdownMenuRadioGroup value={selectedFormatId} onValueChange={setSelectedFormatId}>
                  {qualityOptions.map((o) => (
                    <DropdownMenuRadioItem key={o.id} value={o.id} className="text-xs">
                      {o.label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </section>

      {/* preview / progress */}
      {loadingInfo && (
        <section className={cn(panel, 'flex gap-4 p-4')}>
          <Skeleton className="h-16 w-28 shrink-0 rounded-lg" />
          <GrabbingInfo site={linkIcon?.title.toLowerCase() ?? parseLink(link)?.hostname.replace(/^www\./, '') ?? 'the link'} />
        </section>
      )}

      {videoInfo && !loadingInfo && (
        <section className={cn(panel, 'flex flex-col gap-3 p-4 animate-in fade-in duration-200')}>
          <div className="flex gap-4">
            {videoInfo.thumbnail ? (
              <img
                src={videoInfo.thumbnail}
                alt=""
                className="h-16 w-28 shrink-0 rounded-lg border bg-muted object-cover"
              />
            ) : (
              <div className="h-16 w-28 shrink-0 rounded-lg border bg-muted" />
            )}
            <div className="flex min-w-0 flex-1 flex-col justify-center">
              <p className="line-clamp-2 text-sm leading-snug">{videoInfo.title || sanitizedUrl}</p>
              {videoInfo.duration_string && (
                <p className="mt-1 text-xs text-muted-foreground">{videoInfo.duration_string}</p>
              )}
            </div>
          </div>
        </section>
      )}

      {/* queue */}
      {jobs.length > 0 && (
        <section className={cn(panel, 'flex flex-col p-2')}>
          <div className="flex items-center justify-between px-2 pb-1 pt-0.5">
            <h2 className="text-sm">queue</h2>
            {hasFinished && (
              <Button variant="ghost" size="sm" onClick={clearFinished} className="h-7 text-xs text-muted-foreground">
                clear finished
              </Button>
            )}
          </div>
          <ul className="flex flex-col">
            {jobs.map((job) => (
              <QueueItem
                key={job.id}
                job={job}
                onCancel={() => cancel(job.id)}
                onRemove={() => remove(job.id)}
              />
            ))}
          </ul>
        </section>
      )}

      {/* destination */}
      {downloadPath !== null && (
        <section className={cn(panel, 'flex items-center gap-2 p-2 pl-4')}>
          <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
          <Hint label={downloadPath}>
            <span className="flex-1 truncate text-xs text-muted-foreground">{downloadPath}</span>
          </Hint>
          {pathHistory.length > 1 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" className="h-8 gap-1.5 text-xs">
                  <History className="size-4" />
                  recent locations
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-80 max-w-[90vw]">
                <DropdownMenuLabel className="text-[11px] text-muted-foreground">recent folders</DropdownMenuLabel>
                {pathHistory.map((path) => (
                  <DropdownMenuItem
                    key={path}
                    onClick={() => saveDownloadPath(path, 'download folder updated!')}
                    className="justify-between gap-2 text-xs"
                  >
                    <Hint label={path}>
                      <span className="truncate">{path}</span>
                    </Hint>
                    {path === downloadPath && <span className="shrink-0 text-[10px] text-emerald-600">active</span>}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <Button variant="outline" size="sm" onClick={handleBrowse} className="h-8 bg-background/70 text-xs">
            change
          </Button>
        </section>
      )}
    </div>
  );
}

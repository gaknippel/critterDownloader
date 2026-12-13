import { Outlet } from 'react-router-dom'
import { useEffect, useState } from 'react'
import { getVersion } from '@tauri-apps/api/app'
import Hint from './components/Hint'
import { SidebarProvider, SidebarTrigger, SidebarInset } from "@/components/ui/sidebar"
import { AppSidebar } from "./components/app-sidebar"
import { ThemeProvider, useTheme } from "@/components/theme-provider"
import { TitleBar } from './components/TitleBar'
import { Toaster } from "@/components/ui/sonner"
import Ferrofluid from './components/Ferrofluid'
import Heatwave from './components/Heatwave'
import AcidSquares from './components/AcidSquares'
import GhostFibers from './components/GhostFibers'
import PatternWaves from './components/PatternWaves'
import { DownloadQueueProvider } from './components/download-queue'
import YtDlpBadge from './components/YtDlpBadge'
import VolumeControl from './components/VolumeControl'
import ZoomControl from './components/ZoomControl'
import { useAudioEnergy } from './lib/audio-energy'

// background colors per theme: three accents, a tile color near the theme's background (acid squares),
// and whether to use the backgrounds' light-mode rendering
const BG_THEMES: Record<string, { colors: [string, string, string]; tile: string; light?: boolean }> = {
  light: { colors: ['#f6da3b', '#d4a406', '#fde68a'], tile: '#ece8df', light: true },
  dark: { colors: ['#f6da3b', '#d4a406', '#fde68a'], tile: '#120f17' },
  midnight: { colors: ['#60a5fa', '#6366f1', '#93c5fd'], tile: '#0b1020' },
  forest: { colors: ['#4ade80', '#0d9488', '#86efac'], tile: '#0c1a12' },
  sunset: { colors: ['#fb923c', '#e11d48', '#fecaca'], tile: '#f6e7dc', light: true },
  rose: { colors: ['#f472b6', '#e11d48', '#fbcfe8'], tile: '#f7e4ea', light: true },
  berry: { colors: ['#f472b6', '#c026d3', '#fbcfe8'], tile: '#1a0f16' },
}

// blend two #rrggbb colors, t = 0..1
const mixHex = (a: string, b: string, t: number) => {
  const channel = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16)
  return '#' + [0, 1, 2].map((i) => Math.round(channel(a, i) + (channel(b, i) - channel(a, i)) * t).toString(16).padStart(2, '0')).join('')
}

// the animated background picked in settings > appearance, colored by the current theme
function Background() {
  const { theme, background } = useTheme()
  const resolved = theme === 'system'
    ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : theme
  const bg = BG_THEMES[resolved]
  const light = !!bg.light
  const [main, second] = bg.colors
  // 0..1 loudness of audio editor playback (0 the rest of the time): every background brightens and swells with it,
  // and each one also pushes its own "intensity" knob
  const { level: e, beat, beats } = useAudioEnergy()
  // heatwave is one big bright gradient, so the shared brighten/swell reads as a flash on it
  const shared = background === 'heatwave' ? 0.4 : 1

  if (background === 'none') return null

  return (
    <div
      className="pointer-events-none absolute inset-0"
      style={{ opacity: 0.35 + e * 0.45 * shared, transform: e ? `scale(${1 + e * 0.03 * shared})` : undefined }}
    >
      {background === 'ferrofluid' && (
        <Ferrofluid
          colors={bg.colors}
          lightMode={light}
          // spikes punch up on each hit and settle between them, the surface churns with overall loudness,
          // and strong beats send a ripple across it
          spikeHeight={e || beat ? 0.8 + beat * 1.8 + e * 0.3 : 1} // 1 = its normal look when nothing's playing
          turbulence={1 + e * 1.2}
          brightness={1 + beat * 0.5}
          pulseSignal={beats}
        />
      )}
      {background === 'heatwave' && <Heatwave colors={bg.colors} heat={1 + e * 0.3} />}
      {background === 'acid' && (
        <AcidSquares
          color={bg.tile}
          secondaryColor={second}
          lightMode={light}
          depth={4}
          // louder = squares shift from the theme's main accent to its second one (its pulse rings glitch if animated)
          accentColor={mixHex(main, second, Math.round(e * 50) / 50)}
        />
      )}
      {background === 'fibers' && (
        // white highlights vanish on light themes, so only dark ones get them
        <GhostFibers
          glowColor={main}
          secondaryColor={second}
          lineColor={light ? undefined : '#ffffff'}
          lightMode={light}
          // speed/flow are rates (time += dt * speed), so loud parts make the fibers surge and calm ones ease back
          speed={0.5 + e * 1.5}
          flow={0.4 + e * 1.6}
          brightness={1 + e * 0.8}
          glow={0.8 + e * 0.6}
        />
      )}
      {background === 'patternwaves' && <PatternWaves color={main} backgroundColor="transparent" />}
    </div>
  )
}

// app version, always visible at the right end of the top bar
function VersionTag() {
  const [version, setVersion] = useState('')
  useEffect(() => {
    getVersion().then(setVersion).catch(() => {})
  }, [])
  if (!version) return null
  return (
    <Hint label={`critterDownloader v${version}`}>
      <span className="ml-auto rounded-md px-2 py-1 text-xs tabular-nums text-muted-foreground">v{version}</span>
    </Hint>
  )
}

export default function App() {
  return (
    <ThemeProvider defaultTheme="dark" storageKey="vite-ui-theme">
    <DownloadQueueProvider>
      <div className='select-none h-screen flex flex-col overflow-hidden bg-background text-foreground'>
        <TitleBar />
        <Toaster />
        <YtDlpBadge />
        <SidebarProvider
          defaultOpen={false}
          className="flex-1 overflow-hidden"
          // shadcn default is 16rem; ours just fits the longest label ("support on ko-fi") in the monospace font
          style={{ "--sidebar-width": "13.5rem" } as React.CSSProperties}
        >
          <AppSidebar />
          <SidebarInset className="relative flex flex-col overflow-hidden">
            <Background />
            <div className="relative p-3 shrink-0 flex items-center">
              <SidebarTrigger />
              <VolumeControl />
              <ZoomControl />
              <VersionTag />
            </div>
            <div className="relative flex-1 overflow-auto">
              <Outlet />
            </div>
          </SidebarInset>
        </SidebarProvider>
      </div>
    </DownloadQueueProvider>
    </ThemeProvider>
  )
}

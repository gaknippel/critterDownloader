import { Outlet } from 'react-router-dom'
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

// the animated background picked in settings > appearance, colored by the current theme
function Background() {
  const { theme, background } = useTheme()
  const resolved = theme === 'system'
    ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : theme
  const bg = BG_THEMES[resolved]
  const light = !!bg.light
  const [main, second] = bg.colors

  if (background === 'none') return null

  return (
    <div className="pointer-events-none absolute inset-0 opacity-35">
      {background === 'ferrofluid' && <Ferrofluid colors={bg.colors} lightMode={light} />}
      {background === 'heatwave' && <Heatwave colors={bg.colors} />}
      {background === 'acid' && (
        <AcidSquares color={bg.tile} accentColor={main} secondaryColor={second} lightMode={light} depth={4} />
      )}
      {background === 'fibers' && (
        // white highlights vanish on light themes, so only dark ones get them
        <GhostFibers glowColor={main} secondaryColor={second} lineColor={light ? undefined : '#ffffff'} lightMode={light} />
      )}
      {background === 'patternwaves' && <PatternWaves color={main} backgroundColor="transparent" />}
    </div>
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
        <SidebarProvider defaultOpen={false} className="flex-1 overflow-hidden">
          <AppSidebar />
          <SidebarInset className="relative flex flex-col overflow-hidden">
            <Background />
            <div className="relative p-3 shrink-0 flex items-center">
              <SidebarTrigger />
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

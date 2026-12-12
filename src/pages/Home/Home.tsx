import './Home.css'
import SplitText from '../../components/SplitText'
import steamHappy from '../../assets/steamHappy.gif'
import Honker from '@/components/Honker'
import { useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { open } from '@tauri-apps/plugin-shell'
import { getVersion } from '@tauri-apps/api/app'
import { useEffect, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import { useDownloadQueue } from '@/components/download-queue'

// readable patch behind text over the animated background
const backdrop = 'w-fit rounded-md bg-background/25 px-2 py-0.5 backdrop-blur-sm';

export default function Home() {
  const navigate = useNavigate();
  const [patchNotes, setPatchNotes] = useState('loading patch notes...');
  const [currentVersion, setCurrentVersion] = useState('');
  const { appUpdate, installingUpdate, installAppUpdate } = useDownloadQueue();
  const checkingUpdate = appUpdate === undefined || !currentVersion;

  useEffect(() => {
    const fetchPatchNotes = async () => {
      try {
        const response = await fetch('https://raw.githubusercontent.com/gaknippel/critterDownloader/main/patchNotes.md');
        // the top of patchNotes.md has a warning meant only for old versions of the app
        setPatchNotes(
          response.ok
            ? (await response.text()).replace(/<!-- old-version-warning[\s\S]*?<!-- \/old-version-warning -->\s*/, '')
            : 'Failed to load patch notes.'
        );
      } catch (error) {
        console.error('Error fetching patch notes:', error);
        setPatchNotes('Failed to load patch notes.');
      }
    };

    fetchPatchNotes();
    getVersion().then(setCurrentVersion);
  }, []);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col px-8 pb-10 pt-6">
      <div className="flex items-end justify-between gap-6">
        <div className="flex flex-col gap-3">
          <SplitText
            text="welcome!"
            tag="h1"
            className={`text-6xl tracking-tight ${backdrop}`}
            delay={15}
            duration={0.6}
            ease="power3.out"
            splitType="chars"
            from={{ opacity: 0, y: 40 }}
            to={{ opacity: 1, y: 0 }}
            textAlign="left"
          />
          <p className={`text-muted-foreground ${backdrop}`}>
            tired of all those terrible media downloaders? use this one!
          </p>
          <Button size="lg" onClick={() => navigate('/download')} className="mt-3 w-fit">
            go download something
          </Button>
        </div>
        <div className="flex shrink-0 flex-col items-center gap-1">
          <Honker>
            <img src={steamHappy} alt="" className="size-32 object-contain" />
          </Honker>
          <span className="pointer-events-none rounded-md bg-background/70 px-1.5 py-0.5 text-xs text-muted-foreground backdrop-blur-sm">
            click me!
          </span>
        </div>
      </div>

      {/* invisible while checking so it doesn't flash, but keeps its space */}
      <p className={`mt-8 text-sm text-muted-foreground ${backdrop} ${checkingUpdate ? 'invisible' : ''}`}>
        {checkingUpdate ? (
          'checking for updates...'
        ) : appUpdate ? (
          <>
            v{appUpdate.version} is out (you have v{currentVersion}) —{' '}
            <button
              onClick={installAppUpdate}
              disabled={installingUpdate}
              className="text-amber-500 underline underline-offset-4 hover:text-amber-400 disabled:no-underline disabled:opacity-60"
            >
              {installingUpdate ? 'updating…' : 'update & restart'}
            </button>
          </>
        ) : (
          `v${currentVersion} · up to date`
        )}
      </p>

      <section className="mt-10 border-t pt-6">
        <h2 className={`mb-2 text-xl ${backdrop}`}>patch notes</h2>
        <ScrollArea className="h-[420px] rounded-md bg-background/25 px-4 backdrop-blur-sm">
          <ReactMarkdown
            components={{
              h1: ({ node, ...props }) => <h1 className="markdown-h1" {...props} />,
              h2: ({ node, ...props }) => <h2 className="markdown-h2" {...props} />,
              h3: ({ node, ...props }) => <h3 className="markdown-h3" {...props} />,
              p: ({ node, ...props }) => <p className="markdown-p" {...props} />,
              ul: ({ node, ...props }) => <ul className="markdown-ul" {...props} />,
              ol: ({ node, ...props }) => <ol className="markdown-ol" {...props} />,
              li: ({ node, ...props }) => <li className="markdown-li" {...props} />,
              code: ({ node, ...props }) => <code className="markdown-code" {...props} />,
              a: ({ node, href, children, ...props }) => (
                <a
                  className="markdown-link"
                  href={href}
                  onClick={(e) => {
                    e.preventDefault();
                    if (href) open(href);
                  }}
                  rel="noopener noreferrer"
                  {...props}
                >
                  {children}
                </a>
              ),
            }}
          >
            {patchNotes}
          </ReactMarkdown>
        </ScrollArea>
      </section>
    </div>
  )
}

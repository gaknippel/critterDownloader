import { toast } from 'sonner'

// yt-dlp errors that cookies can fix: bot checks, login walls, age/member/private gates
export const needsSignIn = (message: string) =>
  /sign in to confirm|--cookies|cookies-from-browser|members[- ]only|join this channel|private video|age[- ]restricted|inappropriate for some users|login required|log in to|rate-?limit reached|requested content is not available/i.test(
    message
  )

export const friendlyError = (message: string) =>
  needsSignIn(message) ? 'this site wants you to sign in for this one. set up cookies in settings.' : message

export function toastYtdlpError(title: string, error: unknown, openSettings: () => void) {
  const message = String(error)
  if (needsSignIn(message)) {
    toast.error(title, {
      description: 'this site wants you to be signed in for this one. set up a cookies source in settings.',
      action: { label: 'settings', onClick: openSettings },
      duration: 10000,
    })
  } else {
    toast.error(`${title}: ${message}`)
  }
}

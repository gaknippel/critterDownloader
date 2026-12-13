import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

// animated hover text (same popup as the status icons); use instead of the native `title` attribute
export default function Hint({ label, children }: { label?: React.ReactNode; children: React.ReactElement }) {
  if (!label) return children
  return (
    <Tooltip delayDuration={300}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={6} className="max-w-80 [overflow-wrap:anywhere]">
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

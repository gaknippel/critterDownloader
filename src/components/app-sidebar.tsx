import { Download, Info, Home, Settings, Github, History } from "lucide-react"
import { Link, useLocation } from "react-router-dom"
import { getVersion } from "@tauri-apps/api/app"
import { useEffect, useState } from "react"

import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarFooter,
} from "@/components/ui/sidebar"

const items = [
  { title: "home", url: "/", icon: Home },
  { title: "download", url: "/download", icon: Download },
  { title: "history", url: "/history", icon: History },
  { title: "about", url: "/about", icon: Info },
  { title: "settings", url: "/settings", icon: Settings },
]

const KofiIcon = (props: React.SVGProps<SVGSVGElement>) => (
  <svg role="img" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="currentColor" {...props}>
    <path d="M11.351 2.715c-2.7 0-4.986.025-6.83.26C2.078 3.285 0 5.154 0 8.61c0 3.506.182 6.13 1.585 8.493 1.584 2.701 4.233 4.182 7.662 4.182h.83c4.209 0 6.494-2.234 7.637-4a9.5 9.5 0 0 0 1.091-2.338C21.792 14.688 24 12.22 24 9.208v-.415c0-3.247-2.13-5.507-5.792-5.87-1.558-.156-2.65-.208-6.857-.208m0 1.947c4.208 0 5.09.052 6.571.182 2.624.311 4.13 1.584 4.13 4v.39c0 2.156-1.792 3.844-3.87 3.844h-.935l-.156.649c-.208 1.013-.597 1.818-1.039 2.546-.909 1.428-2.545 3.064-5.922 3.064h-.805c-2.571 0-4.831-.883-6.078-3.195-1.09-2-1.298-4.155-1.298-7.506 0-2.181.857-3.402 3.012-3.714 1.533-.233 3.559-.26 6.39-.26m6.547 2.287c-.416 0-.65.234-.65.546v2.935c0 .311.234.545.65.545 1.324 0 2.051-.754 2.051-2s-.727-2.026-2.052-2.026m-10.39.182c-1.818 0-3.013 1.48-3.013 3.142 0 1.533.858 2.857 1.949 3.897.727.701 1.87 1.429 2.649 1.896a1.47 1.47 0 0 0 1.507 0c.78-.467 1.922-1.195 2.623-1.896 1.117-1.039 1.974-2.364 1.974-3.897 0-1.662-1.247-3.142-3.039-3.142-1.065 0-1.792.545-2.338 1.298-.493-.753-1.246-1.298-2.312-1.298" />
  </svg>
)

const links = [
  { title: "source code", url: "https://github.com/gaknippel/critterDownloader", icon: Github, hover: "group-hover/link:text-foreground" },
  { title: "support on ko-fi", url: "https://ko-fi.com/crittercast", icon: KofiIcon, hover: "group-hover/link:text-[#FF5E5B]" },
]

export function AppSidebar() {
  const { pathname } = useLocation()
  const [version, setVersion] = useState("")

  useEffect(() => {
    getVersion().then(setVersion)
  }, [])

  return (
    <Sidebar collapsible="icon" className="pt-10">
      <SidebarContent>
        <SidebarGroup className="pt-4">
          <SidebarGroupContent>
            <SidebarMenu className="gap-1">
              {items.map((item) => (
                <SidebarMenuItem key={item.title}>
                  <SidebarMenuButton
                    asChild
                    isActive={pathname === item.url}
                    tooltip={item.title}
                    className="h-10 rounded-lg px-3 text-[15px] data-[active=true]:bg-primary data-[active=true]:text-primary-foreground"
                  >
                    <Link to={item.url}>
                      <item.icon className="!size-[18px]" />
                      <span>{item.title}</span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="gap-3 p-3">
        <SidebarMenu className="gap-1">
          {links.map((link) => (
            <SidebarMenuItem key={link.title}>
              <SidebarMenuButton asChild tooltip={link.title} className="group/link h-9 rounded-lg px-3 text-muted-foreground">
                <a href={link.url} target="_blank" rel="noopener noreferrer">
                  <link.icon className={`!size-4 transition-colors ${link.hover}`} />
                  <span>{link.title}</span>
                </a>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
        {version && (
          <span className="px-3 text-[11px] text-muted-foreground/70 group-data-[collapsible=icon]:hidden">
            v{version}
          </span>
        )}
      </SidebarFooter>
    </Sidebar>
  )
}

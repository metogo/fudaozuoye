import type { Metadata, Viewport } from "next";
import "./globals.css";
import "./ui-theme.css";
import "./home-editorial.css";
import "./ui-language.css";

export const metadata: Metadata = {
  title: "专注作业 持续理解",
  description: "面向学生的 K12 引导式自主学习工具",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#fdfdfd",
};

const DIRECT_LAUNCH_BOOT_SCRIPT = `(function(){try{var p=new URLSearchParams(location.search);if(p.get("practice_notebook")==="1"||p.get("practice_demo")==="1"){document.documentElement.setAttribute("data-direct-launch","practice");}else if(p.get("weak_map")==="1"){document.documentElement.setAttribute("data-direct-launch","weak-map");}var ab=(p.get("pay_ab")||"").trim().toLowerCase();if(ab!=="0"&&ab!=="legacy"&&ab!=="a"&&ab!=="free"){var raw=localStorage.getItem("fdzy-wx-ui-cache-v1")||sessionStorage.getItem("fdzy-wx-ui-cache-v1");if(raw){var c=JSON.parse(raw);var ent=c&&c.entitlement;var fresh=typeof c.cachedAt!=="number"||(Date.now()-c.cachedAt<=604800000);var exp=ent&&!ent.isLifetime?(ent.isPaidMember?ent.membershipExpiresAt:ent.trialExpiresAt):null;var expTs=exp?Date.parse(exp):NaN;var active=Boolean(ent&&ent.isMember&&fresh&&(!Number.isFinite(expTs)||expTs>Date.now()));if(active){document.documentElement.setAttribute("data-cached-vip","1");}}}document.addEventListener("click",function(ev){if(window.__fdzyHydrated)return;var t=ev.target;if(t&&t.closest&&t.closest(".home-sheet-beta-entry")){window.__fdzyPendingSheet=true;document.documentElement.setAttribute("data-direct-launch","sheet-check");setTimeout(function(){if(!window.__fdzyHydrated&&document.documentElement.getAttribute("data-direct-launch")==="sheet-check"){document.documentElement.removeAttribute("data-direct-launch");}},6000);}},true);}catch(e){}})();`;

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="zh-CN" suppressHydrationWarning><head><script dangerouslySetInnerHTML={{ __html: DIRECT_LAUNCH_BOOT_SCRIPT }}/></head><body className="apple-ui" suppressHydrationWarning>{children}</body></html>;
}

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

const DIRECT_LAUNCH_BOOT_SCRIPT = `(function(){try{var p=new URLSearchParams(location.search);if(p.get("practice_notebook")==="1"||p.get("practice_demo")==="1"){document.documentElement.setAttribute("data-direct-launch","practice");}else if(p.get("weak_map")==="1"){document.documentElement.setAttribute("data-direct-launch","weak-map");}}catch(e){}})();`;

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="zh-CN" suppressHydrationWarning><head><script dangerouslySetInnerHTML={{ __html: DIRECT_LAUNCH_BOOT_SCRIPT }}/></head><body className="apple-ui" suppressHydrationWarning>{children}</body></html>;
}

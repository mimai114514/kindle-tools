import { Converter } from "@/components/converter"
import { Features } from "@/components/features"
import { Hero } from "@/components/hero"
import { SiteFooter } from "@/components/site-footer"
import { SiteHeader } from "@/components/site-header"

export default function App() {
  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader />
      <main className="flex-1">
        <Hero />
        <div className="pt-8 sm:pt-10">
          <Converter />
        </div>
        <Features />
      </main>
      <SiteFooter />
    </div>
  )
}

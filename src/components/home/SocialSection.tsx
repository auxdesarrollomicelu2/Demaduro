import { FacebookLogoIcon, InstagramLogoIcon, TiktokLogoIcon } from '@phosphor-icons/react'
import PatternOverlay from '../ui/PatternOverlay'

const networks = [
  {
    name: 'Instagram',
    handle: '@demaduro',
    href: 'https://www.instagram.com/demaduro',
    icon: InstagramLogoIcon,
    className: 'bg-gradient-to-r from-[#F58529] via-[#DD2A7B] to-[#8134AF] shadow-[#DD2A7B]/40',
  },
  {
    name: 'TikTok',
    handle: '@demaduro',
    href: 'https://www.tiktok.com/@demaduro',
    icon: TiktokLogoIcon,
    className: 'bg-black shadow-black/40',
  },
  {
    name: 'Facebook',
    handle: 'Demaduro',
    href: 'https://www.facebook.com/demaduro',
    icon: FacebookLogoIcon,
    className: 'bg-[#1877F2] shadow-[#1877F2]/40',
  },
]

export default function SocialSection() {
  return (
    <section className="bg-accent px-4 py-12 sm:px-6 sm:py-16 lg:px-8">
      <div className="relative mx-auto max-w-5xl overflow-hidden rounded-3xl bg-dark px-5 py-10 text-center shadow-xl shadow-primary/20 sm:px-8 sm:py-12">
        <PatternOverlay className="bg-primary opacity-10" tileWidth={380} />

        <div className="relative">
          <p className="text-xs font-bold uppercase tracking-[0.15em] text-yellow-badge sm:text-sm">@demaduro</p>
          <h2 className="mt-3 text-balance font-display text-3xl font-bold text-white sm:text-4xl md:text-5xl">
            Síguenos y antójate todos los días <span aria-hidden="true">🍌</span>
          </h2>
          <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-white/75 sm:text-base">
            Promos, nuevos sabores y mucho queso derretido. No te quedes con las ganas: síguenos en Instagram y TikTok.
          </p>

          <ul className="mt-7 flex flex-col items-stretch justify-center gap-3 sm:flex-row sm:items-center">
            {networks.map(({ name, handle, href, icon: Icon, className }) => (
              <li key={name}>
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Demaduro en ${name}`}
                  className={`flex items-center justify-center gap-3 rounded-full px-6 py-3 text-left text-white shadow-lg transition-transform duration-300 ease-out hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-dark ${className}`}
                >
                  <Icon size={26} aria-hidden="true" />
                  <span>
                    <span className="block font-display text-base font-bold leading-tight">{name}</span>
                    <span className="block text-xs leading-tight text-white/85">{handle}</span>
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  )
}

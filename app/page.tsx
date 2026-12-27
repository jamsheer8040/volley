import TicketSelector from './ticket-selector';
import ThemeSwitch from './theme-switch';
import VenueLink from './venue-link';
import { hasAppSecret } from '../src/booking-keys.ts';
import { readCatalog } from '../src/catalog.ts';
import { orderTicketLimit } from '../src/hold-rules.ts';
import { readPaymentSettings } from '../src/payment-settings.ts';
import { testPaymentsEnabled } from '../src/test-payments.ts';

export const dynamic = 'force-dynamic';

const eventDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });

export default async function Home() {
  const catalog = process.env.DATABASE_URL ? await readCatalog() : undefined;
  const byWhatsapp = Boolean(catalog) && (await readPaymentSettings())?.mode === 'WHATSAPP';
  const tournament = catalog?.tournament;
  const dateRange = tournament
    ? eventDate.formatRange(new Date(tournament.startDate), new Date(tournament.endDate))
    : '2–8 Jan 2027';
  return (
    <div className="page" id="top">
      {tournament?.test && <p className="test-banner" role="note"><strong>TEST EVENT</strong> For testing only. Tickets from this page cannot be used at the real matches.</p>}
      <header className="site-header">
        <a className="wordmark" href="#top" aria-label="SASC VOLLEY home">SASC VOLLEY</a>
        <nav aria-label="Main">
          <span className="edition">{tournament?.name ?? 'Championship 2027'}</span>
          <a href="#schedule">Schedule</a>
          <ThemeSwitch />
          <a className="nav-book" href="#tickets">Book now ↗</a>
        </nav>
      </header>
      <main>
        <section className="hero" aria-labelledby="hero-title">
          <div className="hero-copy">
            <p className="eyebrow">✷ The 2027 edition</p>
            <h1 id="hero-title">Above<br /><em>the net.</em></h1>
            <p className="hero-event">{tournament?.name ?? 'Volleyball Championship'}</p>
            <p className="hero-description">Big hits. Bigger moments.<br />Experience the game live.</p>
            {catalog !== null && <ul className="event-details" aria-label="Event details">
              <li>▣ {dateRange}</li><li>♦ <VenueLink venue={tournament?.venue ?? 'HBM Ground, Nambamvayal'} /></li>
            </ul>}
          </div>
          <div className="hero-art" role="img" aria-label="SASC All India Volley 2027 tournament logo set" />
        </section>
        <div className="ribbon" aria-hidden="true">Rise. <span>✷</span> Spike. <span>✷</span> Conquer. <span>✷</span> Feel the energy.</div>
        <TicketSelector catalog={catalog} byWhatsapp={byWhatsapp} ticketLimit={orderTicketLimit} testMode={testPaymentsEnabled()}
          checkoutEnabled={Boolean(catalog && process.env.CHECKOUT_HOLDS_ENABLED === 'true' && process.env.APP_ORIGIN && hasAppSecret())} />
      </main>
      <footer className="site-footer">
        <div><a href="#top" className="wordmark">SASC VOLLEY</a><p>For the love of the game.</p></div>
        <p className="powered-by">Powered by <img src="/finser-logo.png" alt="Finser" width={77} height={24} /></p>
      </footer>
    </div>
  );
}

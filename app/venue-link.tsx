import { mapLink } from '../src/ticket-design.ts';

export default function VenueLink({ venue }: { venue: string }) {
  return <a className="venue-link" href={mapLink(venue)} target="_blank" rel="noreferrer" aria-label={`${venue}, open in Google Maps`}>{venue}</a>;
}

import type { Metadata } from "next";

/**
 * The Open Graph and Twitter fields for one page (#152).
 *
 * A link shared in a chat is often the first thing anyone sees of the product,
 * and without these it arrives as a blank rectangle with a scraped title. The
 * values come from the page's own title and description rather than one global
 * string, so a shared pricing link says what the pricing page is.
 *
 * The card image is named here rather than left to Next's file convention.
 * That convention only decorates the segment the file sits in: with the image
 * in `src/app/`, the home page got a card and every other route got none. The
 * paths are the routes those same files are served on, resolved against each
 * site's `metadataBase`, so the card always comes from the site's own origin —
 * a third-party image host would break the no-third-party rule as surely as a
 * tracker would.
 */
const CARD = {
  width: 1200,
  height: 630,
  alt: "The SpeechRelay wordmark beside its mark, four transcript turns.",
};
export function socialMetadata({
  origin,
  path,
  title,
  description,
}: {
  origin: string;
  path: string;
  title: string;
  description: string;
}): Metadata {
  const url = new URL(path, origin).href;
  return {
    alternates: { canonical: url },
    openGraph: {
      type: "website",
      siteName: "SpeechRelay",
      url,
      title,
      description,
      images: [{ url: "/opengraph-image.png", ...CARD }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [{ url: "/twitter-image.png", ...CARD }],
    },
  };
}

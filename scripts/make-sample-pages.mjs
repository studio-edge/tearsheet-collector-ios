// Makes the three invented sample pages in __tests__/fixtures/ (same structure as an Instagram embed page,
// invented account names, invented captions, addresses on example.com). Run: node scripts/make-sample-pages.mjs
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', '__tests__', 'fixtures');
const cdn = (name, q = '') => `https://scontent.cdn.example.com/v/${name}${q}`;

const slide = (i) => {
  const u = cdn(`sample_carousel_${i}.jpg`, `?stp=sample&_nc_cat=${100 + i}&oe=SAMPLE`);
  return { __typename: 'GraphImage', shortcode: `Sample${i}`, display_url: u, display_resources: [{ src: u, config_width: 1080, config_height: 1080 }] };
};

function page(media) {
  const ctx = JSON.stringify({ gql_data: { shortcode_media: media } });
  return `<html><body><script>${JSON.stringify({ contextJSON: ctx })}</script></body></html>\n`;
}

// carousel: 4 slides
const slides = [1, 2, 3, 4].map(slide);
writeFileSync(
  join(out, 'embed-carousel.html'),
  page({
    __typename: 'GraphSidecar',
    shortcode: 'SampleCarousel',
    display_url: slides[0].display_url,
    owner: { username: 'example_studio' },
    edge_media_to_caption: { edges: [{ node: { text: 'Sample caption for a test carousel. Invented text, not a real post.' } }] },
    edge_sidecar_to_children: { edges: slides.map((node) => ({ node })) },
  }),
);

// video: cover picture and one video address
const cover = cdn('sample_cover.jpg', '?stp=sample&oe=SAMPLE');
writeFileSync(
  join(out, 'embed-video.html'),
  page({
    __typename: 'GraphVideo',
    shortcode: 'SampleVideo',
    display_url: cover,
    video_url: cdn('sample_clip.mp4', '?token=SAMPLE'),
    owner: { username: 'example_reels' },
    edge_media_to_caption: { edges: [{ node: { text: 'Sample caption for a test video. Invented text.' } }] },
  }),
);

// single picture: no contextJSON, the picture is in the EmbeddedMediaImage tag (with &amp; entities)
const single = cdn('sample_single.jpg', '?stp=sample&_nc_cat=102&oe=SAMPLE').replace(/&/g, '&amp;');
writeFileSync(
  join(out, 'embed-single.html'),
  `<html><body>"contextJSON":null <img class="EmbeddedMediaImage" alt="Instagram post shared by &#064;example_creator" src="${single}"  /></body></html>\n`,
);
console.log('written 3 sample pages');

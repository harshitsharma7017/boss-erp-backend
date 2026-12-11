import type { Media } from '../../contract';

type Variant = { key: string; width: number; height: number };
interface MediaLike {
  width: number;
  height: number;
  blurhash: string;
  variants: { full: Variant; medium: Variant; thumb: Variant };
}

/** Only URLs leave the API: the storage key and the stored byte sizes never do. */
export function mediaDto(id: string, m: MediaLike, base: string): Media {
  const v = (x: Variant) => ({ url: `${base}/${x.key}`, width: x.width, height: x.height });
  return {
    id,
    width: m.width,
    height: m.height,
    blurhash: m.blurhash,
    variants: {
      full: v(m.variants.full),
      medium: v(m.variants.medium),
      thumb: v(m.variants.thumb),
    },
  };
}

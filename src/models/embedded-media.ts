import { Schema } from 'mongoose';

const variant = new Schema(
  {
    key: { type: String, required: true },
    width: { type: Number, required: true },
    height: { type: Number, required: true },
  },
  { _id: false },
);

/** The media snapshot a post or story carries, so a feed page is one query with no joins. */
export const embeddedMediaSchema = new Schema(
  {
    mediaId: { type: Schema.Types.ObjectId, ref: 'Media', required: true },
    width: { type: Number, required: true },
    height: { type: Number, required: true },
    blurhash: { type: String, required: true },
    variants: {
      full: { type: variant, required: true },
      medium: { type: variant, required: true },
      thumb: { type: variant, required: true },
    },
  },
  { _id: false },
);

export type LikeAction = 'insert' | 'delete' | 'noop';

export function likeTransition(alreadyLiked: boolean, wantLiked: boolean): LikeAction {
  if (wantLiked === alreadyLiked) return 'noop';
  return wantLiked ? 'insert' : 'delete';
}

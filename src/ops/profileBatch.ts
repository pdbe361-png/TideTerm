export type ProfileBatchKind =
  'group' | 'star' | 'unstar' | 'pin' | 'unpin' | 'connect' | 'readOnly' | 'remove'

export type ProfileBatchStart = { ids: string[]; kind: ProfileBatchKind }

// The first Main Bot of a new team gets the round fenix avatar; the image ships
// in assets/ and is validated with the same rules as an uploaded Bot photo.
import { readFileSync } from 'node:fs'
import { cleanAvatarImage } from './avatar.js'

let cached

export function defaultMainBotAvatar() {
  cached ??= cleanAvatarImage(`data:image/webp;base64,${readFileSync(new URL('../../assets/main-bot-avatar.webp', import.meta.url)).toString('base64')}`)
  return { image: cached }
}

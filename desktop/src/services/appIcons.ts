import original from '../../../shell/icons/icon.ico'
import azure from '../../../shell/icons/azure.svg'
import endfield from '../../../shell/icons/endfield.svg'
import type { General } from './types'

export const appIcons = { default: original, azure, endfield }

export function activeIcon(g?: General): General['skin'] {
  return g?.appIcon && g.appIcon !== 'auto' ? g.appIcon : g?.skin ?? 'default'
}

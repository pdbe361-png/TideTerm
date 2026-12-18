import { createApp } from 'vue'
import { createPinia } from 'pinia'
import '@xterm/xterm/css/xterm.css'
import './style.css'
import DesktopRoot from './DesktopRoot.vue'

createApp(DesktopRoot).use(createPinia()).mount('#app')

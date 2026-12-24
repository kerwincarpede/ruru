// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

const section = (label, directory) => ({ label, items: [{ autogenerate: { directory } }] });

export default defineConfig({
	site: 'https://kerwincarpede.github.io',
	base: '/ruru',
	integrations: [
		starlight({
			title: 'Ruru',
			description: 'Eyes on every camera. A fast, free, low-latency camera wall for Frigate, on Linux.',
			favicon: '/favicon.svg',
			social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/kerwincarpede/ruru' }],
			editLink: {
				baseUrl: 'https://github.com/kerwincarpede/ruru/edit/main/src/ruru-docs/',
			},
			customCss: [
				'@fontsource-variable/hanken-grotesk',
				'@fontsource-variable/geist-mono',
				'./src/styles/tokens.css',
				'./src/styles/theme.css',
			],
			components: {
				SiteTitle: './src/components/starlight/SiteTitle.astro',
				ThemeProvider: './src/components/starlight/None.astro',
				ThemeSelect: './src/components/starlight/None.astro',
			},
			expressiveCode: {
				themes: ['starlight-dark'],
				styleOverrides: {
					borderRadius: '0.75rem',
					borderColor: 'var(--ru-line)',
					codeBackground: 'var(--ru-well)',
				},
			},
			sidebar: [
				section('Get started', 'get-started'),
				section('The wall', 'wall'),
				section('Guides', 'guides'),
				section('Reference', 'reference'),
				section('Contribute', 'contribute'),
			],
		}),
	],
});

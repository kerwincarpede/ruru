const REACH = 320;

const fine = window.matchMedia('(hover: hover) and (pointer: fine)');
const still = window.matchMedia('(prefers-reduced-motion: reduce)');

let pointer: { x: number; y: number } | null = null;
let frame = 0;

const update = () => {
	frame = 0;
	for (const owl of document.querySelectorAll<SVGSVGElement>('svg[data-follow]')) {
		let x = 0;
		let y = 0;
		if (pointer && fine.matches && !still.matches) {
			const box = owl.getBoundingClientRect();
			const dx = pointer.x - (box.left + box.width / 2);
			const dy = pointer.y - (box.top + box.height / 2);
			const distance = Math.hypot(dx, dy);
			if (distance > 0) {
				const pull = (Math.min(distance, REACH) / REACH) * Number(owl.dataset.follow);
				x = (dx / distance) * pull;
				y = (dy / distance) * pull * 0.6;
			}
		}
		owl.style.setProperty('--follow-x', `${x.toFixed(2)}px`);
		owl.style.setProperty('--follow-y', `${y.toFixed(2)}px`);
	}
};

const schedule = () => {
	if (!frame) frame = requestAnimationFrame(update);
};

document.addEventListener(
	'pointermove',
	(event) => {
		if (event.pointerType !== 'mouse') return;
		pointer = { x: event.clientX, y: event.clientY };
		schedule();
	},
	{ passive: true },
);
document.documentElement.addEventListener('pointerleave', () => {
	pointer = null;
	schedule();
});
window.addEventListener('scroll', schedule, { passive: true });
still.addEventListener('change', schedule);

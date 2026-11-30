// How a stretch of rail is laid on the ground and drawn (the modules are in ./rail/lay-*.ts).
export { type LayRules, type LaidStretch } from './rail/lay-rules.js';
export { forgetLaidGround } from './rail/lay-layers.js';
export { layStretch } from './rail/lay-stretch.js';

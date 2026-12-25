import type { ChunkReassembler, ChunkReassemblerOptions, ChunkFrame } from '../chunking.ts';

export function isChunkFrame(value: unknown): value is ChunkFrame;
export function createBrowserChunkReassembler(options?: ChunkReassemblerOptions): ChunkReassembler;

export interface GrblIdentity {
  transport: 'simulator';
  firmware: string;
}

export interface GrblTransportPort {
  open(): Promise<void>;
  close(): Promise<void>;
  write(bytes: Uint8Array): Promise<void>;
  onData(callback: (bytes: Uint8Array) => void): () => void;
  onDisconnect(callback: () => void): () => void;
  getIdentity(): Promise<GrblIdentity>;
}

const VERTEX_SHADER_SRC = `#version 300 es
in vec2 a_position;
in vec2 a_texCoord;
out vec2 v_texCoord;
void main() {
  gl_Position = vec4(a_position, 0.0, 1.0);
  v_texCoord = a_texCoord;
}`;

const FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;
uniform sampler2D u_frame;
uniform float u_bias;
in vec2 v_texCoord;
out vec4 outColor;
void main() {
  outColor = texture(u_frame, v_texCoord, u_bias);
}`;

/**
 * Hardware-accelerated WebGL2 frame presenter operating directly on `OffscreenCanvas`
 * and WebCodecs `VideoFrame` handles with zero CPU pixel readback during mirroring.
 */
export class WebGL2FrameRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly texture: WebGLTexture;
  private readonly vao: WebGLVertexArrayObject;
  private lastVideoWidth = 0;
  private lastVideoHeight = 0;
  private lastFrame: VideoFrame | null = null;
  private outputWidth = 0;
  private outputHeight = 0;
  private biasLoc: WebGLUniformLocation | null = null;
  private hasTexture = false;

  constructor(private readonly canvas: OffscreenCanvas) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      desynchronized: true,
      powerPreference: 'high-performance'
    });
    if (!gl) {
      throw new Error('WebGL2 context unavailable on OffscreenCanvas');
    }
    this.gl = gl;
    this.program = this.createProgram(gl, VERTEX_SHADER_SRC, FRAGMENT_SHADER_SRC);

    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    const texture = gl.createTexture();
    if (!vao || !vbo || !texture) {
      throw new Error('Failed to allocate WebGL2 GPU resources');
    }
    this.vao = vao;
    this.texture = texture;

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    const quad = new Float32Array([
      -1, -1, 0, 1,
       1, -1, 1, 1,
      -1,  1, 0, 0,
       1,  1, 1, 0
    ]);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);

    const posLoc = gl.getAttribLocation(this.program, 'a_position');
    const texLoc = gl.getAttribLocation(this.program, 'a_texCoord');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(texLoc);
    gl.vertexAttribPointer(texLoc, 2, gl.FLOAT, false, 16, 8);

    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    this.biasLoc = gl.getUniformLocation(this.program, 'u_bias');
  }

  public getDimensions(): { readonly widthPx: number; readonly heightPx: number } {
    return { widthPx: this.lastVideoWidth, heightPx: this.lastVideoHeight };
  }

  public setOutputSize(widthPx: number, heightPx: number): void {
    this.outputWidth = Math.max(0, Math.round(widthPx));
    this.outputHeight = Math.max(0, Math.round(heightPx));
    if (this.hasTexture) {
      this.applyCanvasSize();
      this.draw();
    }
  }

  private applyCanvasSize(): void {
    const w = this.outputWidth > 0 ? this.outputWidth : this.lastVideoWidth;
    const h = this.outputHeight > 0 ? this.outputHeight : this.lastVideoHeight;
    if (w > 0 && h > 0 && (this.canvas.width !== w || this.canvas.height !== h)) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  }

  private draw(): void {
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1f(this.biasLoc, -0.45);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  public renderFrame(frame: VideoFrame): void {
    const w = frame.displayWidth || frame.codedWidth;
    const h = frame.displayHeight || frame.codedHeight;
    if (w > 0 && h > 0 && (w !== this.lastVideoWidth || h !== this.lastVideoHeight)) {
      this.lastVideoWidth = w;
      this.lastVideoHeight = h;
    }
    this.applyCanvasSize();

    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
    const minifying = this.canvas.width < this.lastVideoWidth * 0.95;
    if (minifying) {
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    } else {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }
    this.hasTexture = true;
    this.draw();

    const prev = this.lastFrame;
    try {
      this.lastFrame = frame.clone();
    } catch {
      this.lastFrame = null;
    } finally {
      frame.close();
      prev?.close();
    }
  }

  public async captureSnapshot(options?: {
    readonly mimeType?: 'image/png' | 'image/jpeg' | 'image/webp';
    readonly maxWidth?: number;
    readonly quality?: number;
  }): Promise<{
    readonly mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
    readonly bytes: Uint8Array;
    readonly widthPx: number;
    readonly heightPx: number;
  } | null> {
    if (!this.lastFrame) return null;
    const mimeType = options?.mimeType ?? 'image/jpeg';
    const quality = options?.quality ?? 0.85;
    const srcW = this.lastFrame.displayWidth || this.lastFrame.codedWidth;
    const srcH = this.lastFrame.displayHeight || this.lastFrame.codedHeight;
    if (srcW <= 0 || srcH <= 0) return null;

    const maxW = options?.maxWidth && options.maxWidth > 0 ? options.maxWidth : srcW;
    const scale = Math.min(1, maxW / srcW);
    const outW = Math.max(1, Math.round(srcW * scale));
    const outH = Math.max(1, Math.round(srcH * scale));

    const snapCanvas = new OffscreenCanvas(outW, outH);
    const ctx = snapCanvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(this.lastFrame, 0, 0, outW, outH);
    const blob = await snapCanvas.convertToBlob({ type: mimeType, quality });
    const buf = await blob.arrayBuffer();
    return {
      mimeType,
      bytes: new Uint8Array(buf),
      widthPx: outW,
      heightPx: outH
    };
  }

  public dispose(): void {
    this.lastFrame?.close();
    this.lastFrame = null;
    this.gl.deleteTexture(this.texture);
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteProgram(this.program);
  }

  private createProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
    const vs = this.compileShader(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram();
    if (!prog) throw new Error('Failed to create WebGL2 program');
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog) ?? 'link error';
      gl.deleteProgram(prog);
      throw new Error(`WebGL2 program link failed: ${log}`);
    }
    return prog;
  }

  private compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
    const shader = gl.createShader(type);
    if (!shader) throw new Error('Failed to create WebGL2 shader');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) ?? 'compile error';
      gl.deleteShader(shader);
      throw new Error(`WebGL2 shader compile failed: ${log}`);
    }
    return shader;
  }
}


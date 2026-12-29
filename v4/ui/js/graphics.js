// Without a graphics card in reach (virtual machines, remote desktops, missing drivers) the WebView draws WebGL on the
// processor. The sky alone then takes several cores, away from the work people are waiting for.
export const drawsOnProcessor = (renderer) => /swiftshader|basic render|llvmpipe|softpipe|software/i.test(renderer || "");

export function processorDraws(gl) {
  try {
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    return drawsOnProcessor(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  } catch { return false; }
}

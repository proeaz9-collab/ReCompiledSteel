const shader = `
struct Vertex {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(1) color: vec4f,
  @location(2) world: vec3f,
}
@group(0) @binding(0) var image: texture_2d<f32>;
@group(0) @binding(1) var linearSampler: sampler;
@group(0) @binding(2) var glowMap: texture_2d<f32>;
struct Stage { left: vec4f, right: vec4f }
@group(0) @binding(3) var<uniform> arena: Stage;
fn contact(p: vec3f, foot: vec4f) -> f32 {
  let d = p.xz - foot.xz;
  let nearFloor = 1.0 - smoothstep(0.3, 1.8, abs(p.y - foot.y));
  let offset = d - foot.xz * 0.10;
  let tight = exp2(-dot(d,d)*0.079);
  let soft = exp2(-dot(offset,offset)*0.016);
  return nearFloor * foot.w * (0.42 * tight + 0.34 * soft);
}
// A triangle covering each successively smaller mip level.
@vertex fn downsample(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn reduce(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let halfSize = max(vec2u(1u), textureDimensions(image, 0) / 2u);
  return textureSampleLevel(image, linearSampler, pos.xy / vec2f(halfSize), 0.0);
}
// One instance carries the four distinct guest corners and shared constants.
// Keep both triangles in the original order including non-rectangular quads.
@vertex fn vertex(@builtin(vertex_index) id: u32,
                  @location(0) a: vec4f, @location(1) b: vec4f,
                  @location(2) c: vec4f, @location(3) d: vec4f,
                  @location(4) scale: vec2f, @location(5) color: vec4f) -> Vertex {
  let corners = array<vec4f, 6>(a, b, c, a, c, d);
  let corner = corners[id];
  let xy = corner.xy * scale;
  return Vertex(vec4f(xy.x - 1.0, 1.0 - xy.y, 0.0, 1.0), corner.zw, color, vec3f(0.0));
}
struct Transform {
  p0: vec4f, p1: vec4f, p2: vec4f, p3: vec4f,
  w0: vec4f, w1: vec4f, w2: vec4f,
}
@group(0) @binding(4) var<storage,read> transforms: array<Transform>;
// Skin records are 60 rows of bone transforms followed by optional
// full-precision weights, four per row. Indices are local to each palette.
@group(0) @binding(5) var<storage,read> skin: array<vec4f>;
@vertex fn mesh(@builtin(vertex_index) vertexId: u32, @location(0) position: vec3f, @location(1) uv: vec2f,
    @location(9) normal: u32, @location(10) tag: u32) -> Vertex {
  let material = tag & 255u;
  let transform = transforms[(tag >> 8u) & 2047u];
  let p0 = transform.p0;
  let p1 = transform.p1;
  let p2 = transform.p2;
  let p3 = transform.p3;
  var w0 = transform.w0;
  var w1 = transform.w1;
  var w2 = transform.w2;
  if ((tag & 0x80000000u) != 0u) {
    let palette = u32(transform.w0.x);
    let a = palette + 3u * ((tag >> 19u) & 31u);
    w0 = skin[a];
    w1 = skin[a+1u];
    w2 = skin[a+2u];
    if ((tag & 0x40000000u) != 0u) {
      let b = palette + 3u * ((tag >> 24u) & 31u);
      let index = vertexId - u32(transform.w0.y);
      let t = skin[palette + 60u + index/4u][index%4u];
      w0 = mix(skin[b],w0,t);
      w1 = mix(skin[b+1u],w1,t);
      w2 = mix(skin[b+2u],w2,t);
    }
  }
  let v = vec4f(position, 1.0);
  let world = vec4f(dot(w0,v), dot(w1,v), dot(w2,v), 1.0);
  let clip = vec4f(dot(p0,world), dot(p1,world), dot(p2,world), dot(p3,world));
  // Signed 10:10:10 normals in the rigid vertex declaration. Keep the
  // identity path for crowd records and declarations without normals.
  if (material == 3u) {
    let tint = unpack4x8unorm(normal).bgra;
    return Vertex(clip, uv.yx, tint, world.xyz);
  }
  var light = 1.0;
  var gloss = 0.0;
  if (normal != 0u) {
    let raw = vec3i(vec3u(normal << 22u, normal << 12u, normal << 2u)) >> vec3u(22u);
    let n = vec3f(raw);
    let rotated = vec3f(dot(w0.xyz,n), dot(w1.xyz,n), dot(w2.xyz,n));
    let unit = rotated * inverseSqrt(max(dot(rotated, rotated), 0.001));
    // Guest space has downward Y. Face the key light toward the
    // overhead rig and use the camera axis for the metal edge highlight.
    let key = dot(unit, vec3f(-0.36,-0.84,0.4));
    let edge = pow(1.0 - clamp(abs(dot(unit,p3.xyz)),0.0,1.0),3.0);
    light = 0.69 + 0.68 * max(key,0.0) + 0.24 * edge;
    gloss = pow(max(key,0.0), 14.0) + 0.38 * edge;
  }
  return Vertex(clip, uv.yx, vec4f(light, gloss, f32(material), dot(p3.xyz,p3.xyz)), world.xyz);
}
// Keep opaque pipelines free of discard. The depth test can reject hidden
// fragments before evaluating the lighting and sampling the glow atlas.
@fragment fn armor(v: Vertex) -> @location(0) vec4f {
  let texel = textureSampleBias(image, linearSampler, v.uv, select(0.0, -1.0, v.color.z == 1.0));
  let base = select(texel.rgb, vec3f(0.43,0.45,0.49), v.color.z > 1.5);
  // Separate emission from reflected light. Mesh UVs already include
  // the Xbox half-float component swap. Keep the mask in that space.
  let uv = v.uv;
  let mask = textureSampleLevel(glowMap, linearSampler, uv, 0.0);
  let atom = mask.a >= 0.5;
  let cyan = vec3f(0.09,1.0,0.89);
  let redLight = select(vec3f(1.0,0.15,0.045),cyan,atom);
  let halo = max(0.0, mask.a * 2.0 - 1.01);
  let power = mask.rgb * mask.rgb;
  let emission = redLight * power.r + vec3f(1.0,0.64,0.09) * power.g +
                 vec3f(0.26,0.54,1.0) * power.b;
  let specular = v.color.y * (0.18 + 0.52 * texel.a);
  let steel = max(vec3f(0.0), base * 1.23 - 0.047);
  let logo = select(0.0, smoothstep(0.13,0.34,base.r - base.g), atom);
  let metal = mix(base, steel, select(0.0,1.0,atom)) * (v.color.x * 1.10 + 0.05)
              + specular * select(1.0,1.55,atom);
  return vec4f(metal * (1.0 - logo) + cyan * logo * 1.3 + emission * select(0.89,1.34,atom) + cyan * halo * 0.96, 1.0);
}
fn faceNormal(world: vec3f) -> vec3f {
  let plane = cross(dpdx(world), dpdy(world));
  return plane * inverseSqrt(max(1e-15, dot(plane,plane)));
}
fn shadeArena(v: Vertex, texel: vec4f, floorPlate: bool, face: vec3f) -> vec4f {
  if (v.color.w < 0.01) { return vec4f(texel.rgb,1.0); }
  // Shading is in world coordinates. Derivatives also work for the
  // unlit scenery declaration, where no vertex normal is available.
  let radial = dot(v.world.xz,v.world.xz) * 0.00091;
  let pool = exp2(-radial);
  let height = max(0.0, -12.0 - v.world.y);
  let ceiling = smoothstep(16.0, 64.0, height);
  let sky = vec3f(0.090,0.125,0.165);
  let coolFill = vec3f(0.40,0.49,0.58);
  let spot = vec3f(1.0,0.86,0.64);
  let light = coolFill + spot * (0.20 + 0.74 * pool) * (0.34 + 0.66 * abs(face.y));
  let fog = smoothstep(38.0,200.0,v.position.z / max(v.position.w,0.0001));
  let shadow = max(contact(v.world,arena.left),contact(v.world,arena.right));
  // Warm spill below the four corners of the lighting rig.
  let corner = abs(v.world.xz) - vec2f(39.0);
  let spill = exp2(-dot(corner,corner) * 0.0032) * (1.0 - ceiling);
  let surfaceColor = texel.rgb * (light + 0.42 * spill * spot) * (1.0 - 0.36*ceiling);
  let luminous = smoothstep(0.75,0.99,min(min(texel.r,texel.g),texel.b));
  // The worn steel plate stores reflectance in its alpha channel.
  let sheen = vec3f(0.37,0.42,0.47) * texel.a * (0.23 + pool);
  let lit = select(mix(surfaceColor,vec3f(1.0,0.96,0.81),luminous),
                   surfaceColor * 1.32 + sheen, floorPlate);
  return vec4f(mix(lit * (1.0 - shadow), sky, 0.55*fog), 1.0);
}
@fragment fn floorSurface(v: Vertex) -> @location(0) vec4f {
  let texel = textureSample(image, linearSampler, v.uv);
  let face = faceNormal(v.world);
  return shadeArena(v, texel, true, face);
}
@fragment fn surface(v: Vertex) -> @location(0) vec4f {
  let texel = textureSample(image, linearSampler, v.uv);
  let face = faceNormal(v.world);
  if (texel.a < 0.38) { discard; }
  return shadeArena(v, texel, false, face);
}
// The low-resolution and performance paths use interpolated scenery height.
// Fighters and floor plates keep the original surface and contact shadows.
@fragment fn scenery(v: Vertex) -> @location(0) vec4f {
  let texel = textureSample(image, linearSampler, v.uv);
  if (texel.a < 0.38) { discard; }
  let falloff = clamp(1.1 + 0.008*v.world.y, 0.55, 1.0);
  let light = select(vec3f(0.83,0.86,0.90)*falloff, vec3f(1.0), v.color.w < 0.01);
  return vec4f(texel.rgb * light, 1.0);
}
@fragment fn beam(v: Vertex) -> @location(0) vec4f {
  let sampleColor = textureSample(image, linearSampler, v.uv);
  return vec4f(sampleColor.rgb * v.color.rgb, sampleColor.a * v.color.a * 0.28);
}
@fragment fn fragment(v: Vertex) -> @location(0) vec4f {
  return textureSample(image, linearSampler, v.uv) * v.color;
}`

// The 44-byte declaration carries the explicit weight of the first
// influence. The second weight is implicit. Transform normals without
// translation so highlights follow the moving armor.
export function skinVertex(view, src, palette, floats, dst, stride = 44) {
  const indices = view.getUint32(src + stride - 16)
  const a = indices & 255
  const b = indices >>> 8 & 255
  const t = stride === 32 ? 1 : view.getFloat32(src + 16)
  if (a >= 20 || !(t >= 0 && t <= 1) || (t !== 1 && b >= 20)) return -1
  const x = view.getFloat32(src), y = view.getFloat32(src + 4), z = view.getFloat32(src + 8)
  const packed = view.getUint32(src + stride - 12)
  const nx = packed << 22 >> 22, ny = packed << 12 >> 22, nz = packed << 2 >> 22
  let normal = 0
  for (let axis = 0; axis < 3; axis++) {
    const u = palette + a * 48 + axis * 16
    let m0 = view.getFloat32(u, true), m1 = view.getFloat32(u + 4, true)
    let m2 = view.getFloat32(u + 8, true), m3 = view.getFloat32(u + 12, true)
    if (t !== 1) {
      const v = palette + b * 48 + axis * 16
      m0 = t * m0 + (1-t) * view.getFloat32(v, true)
      m1 = t * m1 + (1-t) * view.getFloat32(v + 4, true)
      m2 = t * m2 + (1-t) * view.getFloat32(v + 8, true)
      m3 = t * m3 + (1-t) * view.getFloat32(v + 12, true)
    }
    floats[dst + axis] = x * m0 + y * m1 + z * m2 + m3
    const component = Math.round(nx * m0 + ny * m1 + nz * m2)
    normal |= (Math.max(-511, Math.min(511, component)) & 1023) << (axis * 10)
  }
  return normal
}

// A prepass can copy the rigid mesh to a different address. Compare
// the camera and full strip before suppressing any large unskinned copy.
export function sameArmorPass(a, b, shorts, words) {
  if (a.indexCount !== b.indexCount || a.baseVertex !== b.baseVertex) return false
  for (let i = 0; i < 16; ++i)
    if (words[a.matrix / 4 + i] !== words[b.matrix / 4 + i]) return false
  for (let i = 0; i < a.indexCount; ++i)
    if (shorts[a.ib / 2 + i] !== shorts[b.ib / 2 + i]) return false
  return true
}

// The 2P snapshot has no blend-state flags. These BC3 resources share
// dimensions with opaque walls, so only classify known content hashes.
export function stageMaterial(hash) {
  if (hash === 3978339998964373524n || hash === 6878095941659196157n) return 3
  if (hash === 3686097651022619993n) return 4
  return 0
}

// Material occupies bits 0..7 and the packed draw slot bits 8..18.
// Zero means invalid. Rigid vertices may contain an unused sentinel bone.
export function skinTag(indices, t) {
  const a = indices & 255, b = indices >>> 8 & 255
  if (a >= 20 || !(t >= 0 && t <= 1) || (t !== 1 && b >= 20)) return 0
  return 0x80000000 | (a << 19) | (t === 1 ? 0 : 0x40000000 | (b << 24))
}

// Only the shadow and bot need positions before GPU submission. Project
// just Y for contact candidates, then X/Z for points at floor height.
function contactAxis(v, j, skin, base, tag, index, axis) {
  const a = base + (tag >>> 19 & 31)*12 + axis*4
  let p = skin[a], q = skin[a+1], r = skin[a+2], s = skin[a+3]
  if (tag & 0x40000000) {
    const b = base + (tag >>> 24 & 31)*12 + axis*4
    const t = skin[base+240+index]
    p = t*p + (1-t)*skin[b]
    q = t*q + (1-t)*skin[b+1]
    r = t*r + (1-t)*skin[b+2]
    s = t*s + (1-t)*skin[b+3]
  }
  return Math.fround(v[j]*p + v[j+1]*q + v[j+2]*r + s)
}

// Use the lowest visible points on the skinned legs. Do not project
// menu previews, elevated arms or airborne robots onto the spectators.
export function locateContacts(passes, vertices, out, skin, words) {
  out.fill(0)
  let count = 0
  for (const {vb,matrix,vertexEnd = matrix,skinOffset} of passes) {
    if (vertexEnd - vb < 24000) continue
    const start = vb / 4, end = vertexEnd / 4
    const point = (j,axis) => skinOffset === undefined ? vertices[j+axis] :
      contactAxis(vertices,j,skin,skinOffset,words[j+5],(j-start)/6,axis)
    let floor = -Infinity
    for (let j=start; j<end; j+=6) {
      floor = Math.max(floor, point(j,1))
      if (floor > -9) break
    }
    if (floor < -16 || floor > -9) continue
    let x = 0, z = 0, n = 0
    for (let j=start; j<end; j+=6) {
      if (point(j,1) < floor - 1.4) continue
      x += point(j,0)
      z += point(j,2)
      n++
    }
    if (!n) continue
    x /= n
    z /= n
    if (!(x*x + z*z < 48*48)) continue
    if (count && (x-out[0])**2 + (z-out[2])**2 < 36) continue
    out.set([x, -12, z, Math.max(0,1-Math.abs(floor+12)/4)], count*4)
    if (++count === 2) break
  }
}

// Layout of the temporary CPU snapshot before strip compaction.
export function meshLayout(ib, indexBytes, vertices) {
  const vb = Math.ceil((ib + indexBytes) / 24) * 24
  const vertexEnd = vb + vertices * 24
  const matrix = Math.ceil(vertexEnd / 112) * 112
  return {vb, vertexEnd, matrix, end: matrix + 112}
}

// Test the whole mesh against each clip plane. One common separating
// plane is required: triangles with all three corners off screen may
// still cover the viewport. Leave a margin for GPU float rounding.
export function outsideCamera(v, begin, end, m) {
  let common = 63
  for (let j = begin; j < end; j += 6) {
    const x = v[j], y = v[j+1], z = v[j+2]
    const a = v[m+16]*x + v[m+17]*y + v[m+18]*z + v[m+19]
    const b = v[m+20]*x + v[m+21]*y + v[m+22]*z + v[m+23]
    const c = v[m+24]*x + v[m+25]*y + v[m+26]*z + v[m+27]
    const w = v[m+12]*a + v[m+13]*b + v[m+14]*c + v[m+15]
    const u = v[m]*a + v[m+1]*b + v[m+2]*c + v[m+3]
    const t = v[m+4]*a + v[m+5]*b + v[m+6]*c + v[m+7]
    const d = v[m+8]*a + v[m+9]*b + v[m+10]*c + v[m+11]
    const slack = 0.01 + Math.abs(w)*0.001
    const edge = w + slack
    common &= (u < -edge) | ((u > edge)<<1) | ((t < -edge)<<2) |
              ((t > edge)<<3) | ((d < -slack)<<4) | ((d > edge)<<5)
    if (!common) return false
  }
  return common !== 0
}

// Contacts and duplicate checks must finish before compacting the snapshot.
// Only join adjacent strips with exactly the same material bindings and
// pipeline. The restart token resets triangle winding between strips.
export function packStrips(batches, words, shorts, indices, transforms) {
  const transformFloats = new Float32Array(transforms.buffer, transforms.byteOffset, transforms.length)
  let vertex = 0, count = 0, slots = 0, draws = 0, run
  const commands = []
  for (const batch of batches) {
    if (!batch.indexCount) {
      commands.push(batch)
      run = null
      continue
    }
    const n = (batch.vertexEnd - batch.vb) / 24
    if (!run || run.group !== batch.group || run.beam !== batch.beam ||
        run.floor !== batch.floor || run.scenery !== batch.scenery || vertex + n - run.baseVertex > 65535) {
      run = {group:batch.group, beam:batch.beam, floor:batch.floor, scenery:batch.scenery,
        firstIndex:count, baseVertex:vertex, indexCount:0}
      commands.push(run)
      draws++
    } else {
      indices[count++] = 65535
    }
    const delta = vertex - run.baseVertex + batch.baseVertex
    const src = batch.ib / 2
    for (let j=0; j<batch.indexCount; ++j) {
      const index = shorts[src+j]
      indices[count++] = index === 65535 ? index : index + delta
    }
    run.indexCount = count - run.firstIndex
    const matrix = batch.matrix / 4
    transforms.set(words.subarray(matrix, matrix+28), slots*28)
    // Compaction only moves vertices toward the beginning of the buffer.
    words.copyWithin(vertex*6, batch.vb/4, batch.vertexEnd/4)
    // vertex_index includes baseVertex, also for merged strips.
    if (batch.skinOffset !== undefined) {
      const meta = slots*28+16
      transformFloats[meta] = batch.skinOffset/4
      transformFloats[meta+1] = vertex
    }
    const slot = slots++ << 8
    for (let j=vertex*6+5; j<(vertex+n)*6; j+=6) words[j] |= slot
    vertex += n
  }
  return {commands, draws, vertexBytes:vertex*24, indexBytes:4*Math.ceil(count/2), slots}
}

const hudFloats = 22
export function packHud(view, record, size, stride, out, offset) {
  const scaleX = view.getFloat32(record + 48, true)
  const scaleY = view.getFloat32(record + 52, true)
  const red = view.getFloat32(record + 64, true)
  const green = view.getFloat32(record + 68, true)
  const blue = view.getFloat32(record + 72, true)
  const alpha = view.getFloat32(record + 76, true)
  let src = record + 80
  for (let quad = 0; quad < size; quad += 4) {
    for (let i = 0; i < 4; i++, src += stride) {
      out[offset++] = view.getFloat32(src)
      out[offset++] = view.getFloat32(src + 4)
      out[offset++] = stride === 20 ? view.getFloat32(src + 12) : 0
      out[offset++] = stride === 20 ? view.getFloat32(src + 16) : 0
    }
    out[offset++] = scaleX
    out[offset++] = scaleY
    out[offset++] = red
    out[offset++] = green
    out[offset++] = blue
    out[offset++] = alpha
  }
  return offset
}

export function waitingOnGame(polls, empty, blocked, queueTotal, completions, cpuMs) {
  return !blocked && empty > polls * 0.6 &&
    completions > 0 && queueTotal / completions < 10 && cpuMs < 20
}

// A missed poll can be retried once before the next refresh. Keep rAF
// running independently, including on browsers without waitAsync.
export function frameWake(signal, retry) {
  let pending = false, idle = false
  let enabled = !!signal && typeof Atomics.waitAsync === 'function'
  return {
    begin() {
      idle = false
      return enabled ? Atomics.load(signal, 0) : 0
    },
    missed(sequence) {
      idle = true
      if (!enabled || pending) return
      try {
        const wait = Atomics.waitAsync(signal, 0, sequence, 50)
        pending = true
        // A publish between begin and wait returns not-equal synchronously.
        Promise.resolve(wait.value).then(result => {
          pending = false
          if (idle && result !== 'timed-out') {
            idle = false
            retry()
          }
        })
      } catch {
        enabled = false
      }
    },
  }
}

export async function attachLiveRenderer(module, canvas, status, onFrame, loader = './load-texture.mjs', height = 720, lights = null, opponent = null, swapCounter = null, performanceMode = false) {
  const { createTextureDecoder } = await import(loader)
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter) throw new Error('WebGPU недоступний')
  const decoder = await createTextureDecoder()
  const device = await adapter.requestDevice()
  // Software adapters can render offscreen even when Chromium cannot
  // allocate a shared compositor surface for a WebGPU canvas.
  const software = adapter.info?.isFallbackAdapter || /swiftshader/i.test(adapter.info?.description ?? '')
  const readback = software || new URLSearchParams(location.search).has('readback')
  const context = canvas.getContext(readback ? '2d' : 'webgpu')
  const format = readback ? 'rgba8unorm' : navigator.gpu.getPreferredCanvasFormat()
  // The guest coordinate space stays 1280x720. All output widths keep
  // WebGPU copy rows aligned to 256 bytes, including software readback.
  const auto = height === 0
  let nextHeight = auto ? (software || readback ? 360 : 720) : height
  let width, depthTexture, depth, target, staging
  function resize(h) {
    if (![180, 360, 540, 720, 1080].includes(h)) throw new RangeError('Invalid render height')
    height = h
    width = height * 16 / 9
    canvas.width = width
    canvas.height = height
    depthTexture?.destroy()
    depthTexture = device.createTexture({ size: [width, height], format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT })
    depth = depthTexture.createView()
    if (readback) {
      target?.destroy()
      staging?.destroy()
      target = device.createTexture({ size: [width, height], format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC })
      staging = device.createBuffer({ size: width * height * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    } else context.configure({ device, format, alphaMode: 'opaque' })
  }
  resize(nextHeight)
  const program = device.createShaderModule({ code: shader })
  let pressure = 0, inFlight = 0
  const bindings = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
    { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
    { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} },
    { binding: 3, visibility: GPUShaderStage.FRAGMENT, buffer: {type:'uniform'} },
    { binding: 5, visibility: GPUShaderStage.VERTEX, buffer: {type:'read-only-storage'} },
    { binding: 4, visibility: GPUShaderStage.VERTEX, buffer: {type:'read-only-storage'} },
  ] })
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bindings] })
  const meshDescriptor = {
    layout,
    vertex: { module: program, entryPoint: 'mesh', buffers: [
      { arrayStride: 24, attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float16x2' },
        { shaderLocation: 9, offset: 16, format: 'uint32' },
        { shaderLocation: 10, offset: 20, format: 'uint32' },
      ] },
    ] },
    primitive: { topology: 'triangle-strip', stripIndexFormat: 'uint16' },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less-equal' },
  }
  const makeMeshPipeline = entryPoint => device.createRenderPipelineAsync({
    ...meshDescriptor,
    fragment: { module: program, entryPoint, targets: [{ format }] },
  })
  // Fixed resolutions only need one arena pipeline. Auto can change
  // the lighting path at runtime without stalling to compile shaders.
  const [armorPipeline, floorPipeline, meshPipeline, sceneryPipeline] = await Promise.all([
    makeMeshPipeline('armor'),
    makeMeshPipeline('floorSurface'),
    !performanceMode && (auto || height > 360) ? makeMeshPipeline('surface') : null,
    performanceMode || auto || height <= 360 ? makeMeshPipeline('scenery') : null,
  ])
  const beamPipeline = await device.createRenderPipelineAsync({
    ...meshDescriptor,
    depthStencil: { ...meshDescriptor.depthStencil, depthWriteEnabled: false },
    fragment: { module: program, entryPoint: 'beam', targets: [{ format, blend: {
      color: { srcFactor: 'src-alpha', dstFactor: 'one' },
      alpha: { srcFactor: 'zero', dstFactor: 'one' },
    } }] },
  })
  const pipeline = await device.createRenderPipelineAsync({
    layout,
    depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' },
    vertex: { module: program, entryPoint: 'vertex', buffers: [{
      arrayStride: hudFloats * 4, stepMode: 'instance', attributes: [
        ...[0, 1, 2, 3].map(i => ({ shaderLocation: i, offset: i * 16, format: 'float32x4' })),
        { shaderLocation: 4, offset: 64, format: 'float32x2' },
        { shaderLocation: 5, offset: 72, format: 'float32x4' },
      ],
    }] },
    fragment: { module: program, entryPoint: 'fragment', targets: [{ format, blend: {
      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
    } }] },
  })
  const sampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear' })
  // Filter receding surfaces and fence wires once per resident texture.
  const reducePipeline = await device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: { module: program, entryPoint: 'downsample' },
    fragment: { module: program, entryPoint: 'reduce', targets: [{format:'rgba8unorm'}] },
  })
  // Encode all new mip chains before the main pass in the same submission.
  let mipEncoder
  function buildLevels(texture, levels) {
    const encoder = mipEncoder ??= device.createCommandEncoder()
    const level = baseMipLevel => texture.createView({baseMipLevel, mipLevelCount:1})
    let previous = level(0)
    for (let i=1; i<levels; i++) {
      const next = level(i)
      const pass = encoder.beginRenderPass({colorAttachments:[
        {view:next, loadOp:'clear', storeOp:'store', clearValue:[0,0,0,0]}
      ]})
      pass.setPipeline(reducePipeline)
      pass.setBindGroup(0, device.createBindGroup({
        layout:reducePipeline.getBindGroupLayout(0),
        entries:[{binding:0,resource:previous},{binding:1,resource:sampler}]
      }))
      pass.draw(3)
      pass.end()
      previous = next
    }
  }
  const wrap = device.createSampler({ mipmapFilter: performanceMode ? 'nearest' : 'linear', minFilter: 'linear', magFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat' })
  const textures = new Map()
  let allocated = 0
  const contacts = new Float32Array(8)
  const stage = device.createBuffer({size:contacts.byteLength,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST})
  // The capture ABI caps each frame at 2048 draws.
  const transforms = new Uint32Array(2048 * 28)
  const transformBuffer = device.createBuffer({size:transforms.byteLength,
    usage:GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST})
  // Reserve space for one palette per draw and one weight per vertex,
  // with each weight list padded to a vec4 boundary.
  const skin = new Float32Array(2048*244 + 4*Math.ceil(16*1024*1024/96))
  const skinBuffer = device.createBuffer({size:skin.byteLength,
    usage:GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST})
  const dark = device.createTexture({size:[1,1], format:'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING})
  const darkView = dark.createView()
  function upload({ width, height, rgba }, filtering = sampler) {
    const glow = filtering === wrap && lights?.({width,height,rgba})
    let mask
    if (glow) {
      mask = device.createTexture({size:[1024,512], format:'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST})
      device.queue.writeTexture({texture:mask},glow,{bytesPerRow:4096},[1024,512])
    }
    const levels = filtering === wrap && Math.min(width,height) >= 64
      ? Math.min(6, Math.floor(Math.log2(Math.min(width,height))) + 1) : 1
    const texture = device.createTexture({ size: [width, height], mipLevelCount:levels, format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT })
    device.queue.writeTexture({ texture }, rgba, { bytesPerRow: width * 4 }, [width, height])
    if (levels > 1) buildLevels(texture, levels)
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: texture.createView() }, { binding: 1, resource: filtering },
      { binding: 2, resource: mask?.createView() ?? darkView },
      { binding: 3, resource: {buffer:stage} },
      { binding: 5, resource: {buffer:skinBuffer} },
      { binding: 4, resource: {buffer:transformBuffer} },
    ] })
    return { texture, group, mask, size: Math.ceil(rgba.byteLength * (levels > 1 ? 4/3 : 1)) + (glow?.byteLength ?? 0) }
  }
  const white = upload({ width: 1, height: 1, rgba: new Uint8Array([255, 255, 255, 255]) })
  function material(view, start, mesh = false) {
    const length = view.getUint32(start + 12, true)
    if (!length) return white.group
    const hash = view.getBigUint64(start + 16, true)
    const key = mesh ? ~hash : hash
    let item = textures.get(key)
    if (!item) {
      const address = view.getUint32(start + 8, true)
      if (!address || length > view.byteLength - address) return white.group
      const bytes = new Uint8Array(36 + length)
      const header = new Uint32Array(bytes.buffer, 0, 9)
      header.set([0x52535458, 1])
      bytes.set(new Uint8Array(view.buffer, start + 24, 24), 8)
      header[8] = length
      bytes.set(new Uint8Array(view.buffer, address, length), 36)
      item = upload(decoder.decode(bytes), mesh ? wrap : sampler)
      allocated += item.size
    }
    // A font atlas may be referenced hundreds of times per frame.
    if (item.frame !== presented) {
      item.frame = presented
      textures.delete(key)
      textures.set(key, item)
    }
    return item.group
  }

  let vertices = new Float32Array(4096)
  // Extended snapshots cap geometry at 16 MiB. Pack XYZ, half UV, matrices
  // and padded uint16 indices into a single aligned upload per frame.
  const storage = new ArrayBuffer(16 * 1024 * 1024)
  const floats = new Float32Array(storage)
  const words = new Uint32Array(storage)
  const shorts = new Uint16Array(storage)
  let packed = new Uint16Array(262144)
  const geometry = device.createBuffer({ size: storage.byteLength,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST })
  let buffer
  let frame
  let closed = false
  const signal = swapCounter == null ? null : new Int32Array(module.HEAPU8.buffer, swapCounter, 1)
  let previousSwap = signal ? Atomics.load(signal, 0) : 0, early = 0
  let blocked = 0, empty = 0, polls = 0
  let queueTotal = 0, completions = 0
  function completed(at) {
    queueTotal += performance.now() - at
    completions++
  }
  let presented = 0, lastCount = 0, lastTime = performance.now()
  async function render(start) {
    const started = performance.now()
    const count = module._rs_draw_count()
    module.refreshFrameHeap?.()
    const view = new DataView(module.HEAPU8.buffer)
    const captureMs = count ? view.getFloat32(start + 60, true) : 0
    opponent?.begin()
    const batches = []
    const streams = new Map()
    const armorPasses = []
    let used = 0, cursor = 0, meshes = 0, skinUsed = 0
    for (let i = 0; i < count; ++i) {
      const record = start
      let size = view.getUint32(record, true)
      const stride = view.getUint32(record + 4, true)
      const scaleX = view.getFloat32(record + 48, true)
      const scaleY = view.getFloat32(record + 52, true)
      let data = record + 80
      start = data + stride * size
      if (stride === 28 || stride === 32 || stride === 44) {
        const indexCount = view.getUint32(start, true)
        const constants = start + 4
        const indices = constants + 112
        start = indices + Math.ceil(indexCount / 2) * 4
        const stream = view.getUint32(record + 56, true) * 64 + stride
        if (size >= 256) streams.set(stream, {size,data})
        if (!size) {
          const shared = streams.get(stream)
          if (!shared) continue
          data = shared.data
          size = shared.size
        }
        // Legacy 2P snapshots contain only fetch slot zero. Distinguish
        // the observed 2048x1024 BC3 armor atlas from the 640x360
        // render target (no guest render-to-texture pass in this build).
        const formatId = view.getUint32(record + 28, true) & 63
        const dims = view.getUint32(record + 32, true)
        const w = (dims & 8191) + 1, h = ((dims >>> 13) & 8191) + 1
        // Exclude shadow and preview passes. They reuse the same geometry
        // but sample the previous render target or a stale audience atlas.
        const clipZ = view.getFloat32(constants + 44, true)
        const clipW = view.getFloat32(constants + 60, true)
        if ((clipZ === 750 && clipW === 1000) ||
            (formatId === 6 && w === 640 && h === 360) ||
            (clipW === 0 && clipZ === -1 && w === 512 && stride === 32)) continue
        const fallback = !view.getUint32(record + 12, true)
        const armor = stride !== 28 && formatId === 20 && w === 2048 && h === 1024
        if (stride === 44 && !armor) continue
        // Stage-light billboards and cones use vertex tint and additive
        // blending. Treating their BC3 masks as solid hides the fighters.
        const stageKind = stride === 32 && formatId === 20
          ? stageMaterial(view.getBigUint64(record + 16, true)) : 0
        const beam = stageKind === 3 || (stride === 32 && formatId === 20 && size <= 36 &&
          (w === 128 || w === 256) && (h === 128 || h === 256) &&
          (view.getFloat32(constants + 76, true) !== 0 ||
           view.getFloat32(constants + 92, true) !== 0 ||
           view.getFloat32(constants + 108, true) !== 0))
        // Draws often reference a small slice of a shared vertex buffer.
        // Preserve strip restart and offset the original indices at draw time.
        let first = size, last = -1
        const ib = cursor
        const indexBytes = start - indices
        if (ib + indexBytes > storage.byteLength) continue
        for (let j = 0; j < indexCount; j++) {
          const index = view.getUint16(indices + j * 2)
          shorts[ib / 2 + j] = index
          if (index === 65535) continue
          if (index < first) first = index
          if (index > last) last = index
        }
        if (last < first || last >= size) continue
        const {vb, vertexEnd, matrix, end} = meshLayout(ib, indexBytes, last - first + 1)
        if (end > storage.byteLength) continue
        const palette = view.getUint32(record + 48, true)
        const weighted = armor && palette && palette + 964 <= view.byteLength &&
          view.getUint32(palette + 960, true) === view.getUint32(record + 52, true)
        if (stride === 44 && !weighted) continue
        const skinOffset = weighted ? skinUsed : undefined
        const skinEnd = weighted ? skinUsed + 240 + (stride === 44 ? Math.ceil((last-first+1)/4)*4 : 0) : skinUsed
        if (skinEnd > skin.length) continue
        if (weighted) skin.set(new Float32Array(view.buffer, palette, 240), skinUsed)
        let valid = true
        const kind = beam ? 3 : fallback ? 2 : armor ? 1 : stageKind
        for (let j = first; j <= last; j++) {
          const src = data + j * stride
          const dst = vb / 4 + (j - first) * 6
          let tag = kind
          if (weighted) {
            const t = stride === 32 ? 1 : view.getFloat32(src+16)
            const flags = skinTag(view.getUint32(src+stride-16), t)
            if (!flags) { valid = false; break }
            if (t !== 1) skin[skinUsed+240+j-first] = t
            tag |= flags
          }
          words[dst] = view.getUint32(src)
          words[dst + 1] = view.getUint32(src + 4)
          words[dst + 2] = view.getUint32(src + 8)
          words[dst + 3] = view.getUint32(src + stride - 4)
          words[dst + 4] = weighted ? view.getUint32(src+stride-12) :
            stride === 32 && (armor || fallback) ? view.getUint32(src + 20) : 0
          if (beam) words[dst + 4] = stageKind === 3 ? 0xafffd699 : view.getUint32(src + 24)
          words[dst + 5] = tag
        }
        if (!valid || (weighted && view.getUint32(palette + 960, true) !== view.getUint32(record + 52, true))) continue
        for (let j = 0; j < 28; j++) words[matrix / 4 + j] = view.getUint32(constants + j * 4, true)
        skinUsed = skinEnd
        // Small rigid strips already fit in one KiB. Let WebGPU clip them
        // instead of doing their world and projection transforms twice.
        // Keep CPU rejection for software devices and larger uploads.
        const gpuClip = !software && end - ib <= 1024
        if (!armor && !gpuClip && outsideCamera(floats, vb/4, vertexEnd/4, matrix/4)) continue
        batches.push({
          armor, beam, skinOffset, floor: kind === 4, scenery: kind === 0,
          group: fallback ? white.group : material(view, record, true),
          indexCount, vb, vertexEnd, matrix, ib, baseVertex: -first,
        })
        if (armor) armorPasses.push(batches.at(-1))
        cursor = end
        meshes++
        continue
      }
      if (![12, 20].includes(stride) || Math.abs(scaleX * 1280 - 2) > 0.01 ||
          Math.abs(scaleY * 720 - 2) > 0.01) continue
      if (stride === 20 && opponent) opponent.hud(view.getUint32(record+16,true), view, data)
      const group = stride === 12 ? white.group : material(view, record)
      if (size % 4) continue
      const required = used + (size / 4) * hudFloats
      if (required > vertices.length) {
        const larger = new Float32Array(Math.max(required, vertices.length * 2))
        larger.set(vertices)
        vertices = larger
      }
      const first = used / hudFloats
      used = packHud(view, record, size, stride, vertices, used)
      // Only adjacent HUD draws can merge without changing transparency order.
      const previous = batches.at(-1)
      if (previous?.group === group && previous.first !== undefined) previous.count += used / hudFloats - first
      else batches.push({ group, first, count: used / hudFloats - first })
    }
    if (!used && !cursor) return
    if (cursor) {
      locateContacts(armorPasses, floats, contacts, skin, words)
      device.queue.writeBuffer(stage, 0, contacts)
    }
    opponent?.tick(cursor ? contacts : null)
    if (nextHeight !== height) resize(nextHeight)
    // A prepass can reference the same robot geometry with a stale texture.
    const visible = armorPasses.length ? batches.filter(batch =>
      batch.armor || batch.beam || !(batch.indexCount >= 128) ||
      !armorPasses.some(pass => sameArmorPass(batch, pass, shorts, words))) : batches
    let required = 0
    for (const batch of visible) if (batch.indexCount) required += batch.indexCount + 1
    if (required > packed.length) packed = new Uint16Array((required+1) & ~1)
    const {commands, draws, vertexBytes, indexBytes, slots} =
      packStrips(visible, words, shorts, packed, transforms)
    if (vertexBytes) {
      shorts.set(packed.subarray(0,indexBytes/2),vertexBytes/2)
      device.queue.writeBuffer(geometry, 0, storage, 0, vertexBytes + indexBytes)
      if (skinUsed) device.queue.writeBuffer(skinBuffer, 0, skin.buffer, 0, skinUsed*4)
      device.queue.writeBuffer(transformBuffer, 0, transforms.buffer, 0, slots*112)
    }
    if (used && (!buffer || buffer.size < used * 4)) {
      buffer?.destroy()
      buffer = device.createBuffer({ size: vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST })
    }
    if (used) device.queue.writeBuffer(buffer, 0, vertices, 0, used)
    const encoder = mipEncoder ?? device.createCommandEncoder()
    mipEncoder = undefined
    const pass = encoder.beginRenderPass({ colorAttachments: [{
      view: (target ?? context.getCurrentTexture()).createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1],
    }], depthStencilAttachment: { view: depth, depthClearValue: 1,
      depthLoadOp: 'clear', depthStoreOp: 'discard' } })
    if (indexBytes) pass.setIndexBuffer(geometry, 'uint16', vertexBytes, indexBytes)
    const arenaPipeline = performanceMode || height <= 360 ? sceneryPipeline : meshPipeline
    let activePipeline, activeGroup, activeBuffer
    for (const batch of commands) {
      const nextPipeline = !batch.indexCount ? pipeline :
        batch.beam ? beamPipeline : batch.scenery ? arenaPipeline :
        batch.floor ? floorPipeline : armorPipeline
      if (activePipeline !== nextPipeline) {
        pass.setPipeline(nextPipeline)
        activePipeline = nextPipeline
        const source = batch.indexCount ? geometry : buffer
        if (source !== activeBuffer) {
          pass.setVertexBuffer(0, source)
          activeBuffer = source
        }
      }
      if (activeGroup !== batch.group) {
        pass.setBindGroup(0, batch.group)
        activeGroup = batch.group
      }
      if (batch.indexCount) {
        pass.drawIndexed(batch.indexCount, 1, batch.firstIndex, batch.baseVertex)
      } else {
        pass.draw(6, batch.count, 0, batch.first)
      }
    }
    pass.end()
    if (readback) encoder.copyTextureToBuffer({ texture: target },
      { buffer: staging, bytesPerRow: width * 4 }, [width, height])
    device.queue.submit([encoder.finish()])
    const submitted = performance.now()
    const cpuMs = Math.round(submitted - started)
    if (!readback) {
      // Do not let slow adapters accumulate stale frames and input latency.
      inFlight++
      const done = () => { inFlight--; completed(submitted) }
      device.queue.onSubmittedWorkDone().then(done, done)
    } else {
      await staging.mapAsync(GPUMapMode.READ)
      if (closed) return
      context.putImageData(new ImageData(new Uint8ClampedArray(staging.getMappedRange()), width, height), 0, 0)
      staging.unmap()
      completed(submitted)
    }
    while (allocated > 64 * 1024 * 1024) {
      const [key, item] = textures.entries().next().value
      if (item.frame === presented) break // retain the visible working set
      item.texture.destroy()
      item.mask?.destroy()
      allocated -= item.size
      textures.delete(key)
    }
    onFrame?.()
    canvas.hidden = false
    const now = performance.now()
    ++presented
    if (presented === 1 || now - lastTime >= 1000) {
      const rate = presented === 1 ? '…' : ((presented - lastCount) * 1000 / (now - lastTime)).toFixed(1)
      const queue = completions ? Math.round(queueTotal / completions) + ' мс' : '…'
      const percent = n => Math.round(n * 100 / Math.max(1, polls)) + '%'
      const swaps = signal ? Atomics.load(signal, 0) : 0
      const guestRate = ((swaps - previousSwap) >>> 0) * 1000 / Math.max(1, now - lastTime)
      previousSwap = swaps
      status.textContent = `WebGPU · ${height}p · ${rate} FPS${performanceMode ? ' · Швидкий режим' : ''} · CPU ${cpuMs} мс · ${software ? 'програмний рендеринг' : 'GPU'} · 3D ${meshes} → ${draws} · кадр ${presented} · текстур ${textures.size}\n` +
        `Знімок Wasm ${captureMs.toFixed(1)} мс · Черга WebGPU ${queue} · Порожніх опитувань ${percent(empty)} · Черга повна ${percent(blocked)}` +
        (signal && presented > 1 ? ` · VdSwap/с ${guestRate.toFixed(1)} · Ранніх кадрів ${early}` : '')
      early = 0
      // Reducing resolution cannot fix a slow guest producer. Preserve
      // detail when the GPU queue drains quickly and mostly waits for Wasm.
      const waitingForGuest = waitingOnGame(polls, empty, blocked, queueTotal, completions, cpuMs)
      polls = empty = blocked = queueTotal = completions = 0
      if (auto && presented > 1) {
        const fps = Number(rate)
        const visible = !document.hidden && now - lastTime < 2500
        const down = height === 360 ? 18 : 43
        const up = height === 180 ? 38 : 57
        const direction = visible ? (fps < down && !waitingForGuest ? -1 : fps >= up ? 1 : 0) : 0
        pressure = direction * pressure > 0 ? pressure + direction : direction
        if (pressure <= -2 || pressure >= 6) {
          nextHeight = Math.min(720, Math.max(180, height + direction * 180))
          pressure = 0
        }
      }
      lastTime = now
      lastCount = presented
    }
  }
  function close() {
    closed = true
    cancelAnimationFrame(frame)
    if (!readback) context.unconfigure()
    device.destroy()
  }
  function fail(error) {
    if (closed) return
    status.textContent = 'Помилка WebGPU. ' + error.message
    close()
  }
  const wake = frameWake(readback ? null : signal, () => {
    if (closed || document.hidden || inFlight >= 2) return
    try {
      const address = module._rs_take_frame()
      if (!address) return
      early++
      render(address).catch(fail)
    } catch (error) { fail(error) }
  })
  async function tick() {
    try {
      const sequence = wake.begin()
      polls++
      const address = inFlight < 2 ? module._rs_take_frame() : 0
      if (inFlight >= 2) blocked++
      else if (!address) { empty++; wake.missed(sequence) }
      if (address) await render(address)
      if (closed) return
      frame = requestAnimationFrame(tick)
    } catch (error) {
      fail(error)
    }
  }
  device.lost.then(info => {
    if (closed) return
    status.textContent = 'Втрачено пристрій WebGPU. ' + info.message
    close()
  })
  tick()
  return close
}
// Character archives contain separate BC3 color and glowmask DDS files.
// Bound the Yuke's BPE expansion even for malformed local mod packages.
function characterEntry(pac, id) {
  const view = new DataView(pac.buffer, pac.byteOffset, pac.byteLength)
  const u32 = i => view.getUint32(i, true)
  const base = 0x4000
  if (u32(base) !== 0x48434150 || u32(base+4) > 64) return
  const count = u32(base+4)
  for (let i = 0; i < count; i++) {
    const at = base + 8 + i * 12
    if (u32(at) !== id) continue
    let p = base + 8 + count * 12 + u32(at+4)
    const end = p + u32(at+8)
    if (end > pac.length || end-p < 16) return
    if (u32(p) !== 0x20455042) return pac.subarray(p, end)
    const limit = p + 16 + u32(p+8), size = u32(p+12)
    if (limit > end || size > 8388608) return
    const out = new Uint8Array(size), left = new Uint8Array(256)
    const right = new Uint8Array(256), stack = new Uint8Array(256)
    let written = 0
    p += 16
    while (p < limit && written < size) {
      for (let j=0; j<256; j++) left[j] = j
      let j = 0
      while (j < 256) {
        if (p >= limit) return
        let run = pac[p++]
        if (run > 127) { j += run-127; run = 0 }
        if (j === 256) break
        if (j+run >= 256) return
        for (; run >= 0; run--, j++) {
          left[j] = pac[p++]
          if (j !== left[j]) right[j] = pac[p++]
        }
      }
      const last = p + 2 + view.getUint16(p, true)
      if (last > limit) return
      p += 2
      let top = 0
      while (p < last || top) {
        const sym = top ? stack[--top] : pac[p++]
        if (left[sym] === sym) {
          if (written === size) return
          out[written++] = sym
        } else {
          if (top > 254) return
          stack[top++] = right[sym]
          stack[top++] = left[sym]
        }
      }
    }
    if (written === size) return out
  }
}

function characterDDS(data, name, width) {
  if (!data) return
  const view = new DataView(data.buffer, data.byteOffset, data.length)
  const u32 = i => view.getUint32(i, true)
  const count = u32(0)
  if (count > 32) return
  for (let i=0; i<count; i++) {
    const entry = 16 + i*32
    const label = String.fromCharCode(...data.subarray(entry, entry+16)).split('\0')[0]
    if (label !== name) continue
    const pos = u32(entry+24)
    if (u32(pos) !== 0x20534444 || u32(pos+84) !== 0x35545844 ||
        u32(pos+16) !== width || u32(pos+12) !== width/2 ||
        pos+128+width*width/2 > data.length) return
    return new DataView(data.buffer, data.byteOffset+pos+128, width*width/2)
  }
}

// BC3 always uses the four-color RGB565 palette regardless of endpoint order.
function blockPalette(dds, pos, colors) {
  for (let i=0; i<2; i++) {
    const c = dds.getUint16(pos+8+i*2, true)
    colors[i*3] = (c>>11)*255/31
    colors[i*3+1] = ((c>>5)&63)*255/63
    colors[i*3+2] = (c&31)*255/31
  }
  for (let k=0; k<3; k++) {
    colors[k+6] = (colors[k]*2+colors[k+3])/3
    colors[k+9] = (colors[k]+colors[k+3]*2)/3
  }
}

function softenLights(pixels) {
  // Bake a small secondary lobe into alpha once, without a per-frame
  // blur pass. A triangular kernel avoids hard rings around the grille.
  const row = new Uint8Array(1024 * 512)
  for (let y = 0; y < 512; y++) {
    for (let x = 0; x < 1024; x++) {
      const i = y * 1024 + x
      const red = pixels[i * 4]
      if (red < 48) continue
      for (let j = Math.max(-9, -x); j <= Math.min(9, 1023-x); j++)
        row[i+j] += Math.floor(red * (10-Math.abs(j)) / 100)
    }
  }
  for (let i = 0; i < row.length; i++) {
    let sum = 0
    for (let j = -9; j <= 9; j++)
      sum += (row[i+j*1024] || 0) * (10-Math.abs(j))
    pixels[i*4+3] = 128 + Math.min(127, Math.floor(sum / 110))
  }
}

// Match the decoded diffuse pixels, never the character selection order.
// Slot zero is all that the original browser runtime exports.
export function robotLights(files) {
  const models = []
  for (const {path, bytes} of files) {
    const match = /^\/installed\/game\/pac\/(?:ch\/)?ch(50|10[0-5])\.pac$/i.exec(path)
    if (!match || models.length >= 7) continue
    try {
      const diffuse = characterDDS(characterEntry(bytes,12),'color',2048)
      if (!diffuse) continue
      const palette = new Uint8Array(12), signature = []
      for (let i=0; i<48; ++i) {
        const block = (1739 + i*7907) % 131072
        blockPalette(diffuse, block*16, palette)
        const off = (diffuse.getUint8(block*16+12)&3)*3
        const pixel = ((block>>9)*4*2048 + (block&511)*4)*4
        signature.push([pixel, ...palette.subarray(off,off+3)])
      }
      const mask = characterDDS(characterEntry(bytes,10),'glowmask',1024)
      if (mask) models.push({id:Number(match[1]), signature, mask})
    } catch { /* A custom archive may omit or replace the standard material. */ }
  }
  return ({width,height,rgba}) => {
    if (width !== 2048 || height !== 1024) return
    for (const {id,signature,mask} of models) {
      if (!signature.every(([p,r,g,b]) => Math.abs(r-rgba[p])<=3 &&
          Math.abs(g-rgba[p+1])<=3 && Math.abs(b-rgba[p+2])<=3)) continue
      const pixels = new Uint8Array(1024*512*4), colors = new Uint8Array(12)
      for (let pos=0; pos<mask.byteLength; pos+=16) {
        blockPalette(mask,pos,colors)
        let codes = mask.getUint32(pos+12,true)
        for (let j=0; j<16; j++, codes>>>=2) {
          const off = (codes&3)*3
          const p = (((pos>>12)*4+(j>>2))*1024+((pos>>4)&255)*4+(j&3))*4
          pixels[p] = colors[off]
          pixels[p+1] = colors[off+1]
          pixels[p+2] = colors[off+2]
        }
      }
      if (id === 100) softenLights(pixels)
      return pixels
    }
  }
}

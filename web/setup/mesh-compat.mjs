// Compatibility adapter for the exact original 2P capture ABI. The user's
// ZIP stays untouched. Never apply offsets to a different compiler output.
const swapCounter2P = 671484
async function meshRuntime(blob, crowd = true) {
  const src = new Uint8Array(await blob.arrayBuffer())
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', src))
  if (Array.from(digest, x => x.toString(16).padStart(2,'0')).join('') !==
      'dcdedffdc382fadfe114d19b42efe48b60690e4e19765e07b0d972c6f7850f34') return blob
  function leb(n, signed = false) {
    const bytes = []
    while (n >= (signed ? 64 : 128)) {
      bytes.push((n & 127) | 128)
      n >>>= 7
    }
    return [...bytes, n]
  }
  // sub_822570D0 just before enqueue. Local 2 is the stack frame,
  // 1 = GuestMemory, 6 = VS constants. Reuse otherwise empty mesh
  // constants for a pointer and sequence number. Two private globals
  // per Wasm instance hold a lazy ring and its cursor.
  const c = n => [0x41,...leb(n,true)]
  const body = [
    // Both rigid (32) and weighted (44) parts reference a palette.
    // Restrict the additional copies to the 2048 x 1024 armor atlas.
    0x20,2,0x28,2,20,...c(28),0x47,
    0x20,2,0x28,2,32,...c(0x3ffffff),0x71,...c(2047 | (1023 << 13)),0x46,
    0x71,0x04,0x40,
      0x23,27, 0x45, 0x04,0x40,
        ...c(8192*1024), 0x10,...leb(30192), 0x24,27, // operator new
      0x0b,
      0x23,28,...c(1),0x6a,0x24,28,
      0x23,27,0x23,28,...c(8191),0x71,...c(10),0x74,0x6a,0x21,4,
      0x20,2,0x20,4,0x36,2,48,
      0x20,2,0x23,28,0x36,2,52,
      0x20,4,...c(0),0x36,2,...leb(960),
      ...c(0),0x21,0,
      0x03,0x40,
        0x20,1,0x20,6,...c(74*16),0x6a,0x20,0,0x6a,
        0x20,4,0x20,0,0x6a,0x10,...leb(524), // GuestMemory::Load<uint32_t>
        0x45,0x0d,1,
        0x20,0,...c(4),0x6a,0x22,0,...c(960),0x49,0x0d,0,
      0x0b,
      0x20,4,0x23,28,0x36,2,...leb(960),
    0x0b,
  ]
  // PublishGuestFrame holds the draw lock. For indexed submeshes sharing
  // the exact same stream, carry a reference instead of repeatedly copying
  // the entire vertex buffer. Keep each index strip, texture and matrix.
  // Local 2 = Draw*, local 3 is reassigned just after this hook.
  const stream = [
    0x20,2,0x20,2,0x28,2,0,0x36,2,44,
    0x20,2,0x28,2,4,...c(256),0x4f,0x04,0x40,
      0x20,2,0x21,3,
      0x02,0x40,0x03,0x40,
        0x20,3,...c(0),0x28,2,...leb(671516),0x4d,0x0d,1,
        0x20,3,...c(188),0x6b,0x21,3,
        ...[0,4,8].flatMap(offset => [
          0x20,3,0x28,2,offset,0x20,2,0x28,2,offset,0x47,0x0d,0,
        ]),
        0x20,3,0x28,2,68,0x45,0x0d,0,
        0x20,2,...c(0),0x36,2,4,
      0x0b,0x0b,
    0x0b,
  ]
  // Skip the arena audience (28-byte stream) before copying guest geometry.
  const strides = crowd ? [0,4,16] : [4,16]
  const branches = [14,17,...Array.from({length:17},(_,i)=>strides.includes(i)?0:1),1]
  // Measure the complete publication (including lock acquisition). Word
  // 15 of the first record is reserved in this ABI. Use a function local
  // so simultaneous workers never share a start time.
  const clock = [0x10,...leb(288)] // emscripten_get_now, f64 milliseconds
  const begin = [1,0x7c,...clock,0x21,25]
  const finish = [
    ...c(0),0x28,2,...leb(671616),0x04,0x40, // building.count
      ...c(0),0x28,2,...leb(671592), // building.words.data()
      ...clock,0x20,25,0xa1,0xb6,0x38,2,60,
    0x0b,
  ]
  const publishGrowth = stream.length + begin.length + finish.length
  const growth = body.length + branches.length - 8
  // Each worker has a separate Wasm instance. Keep displaced entries from
  // the original 16-slot TLS page cache here (12 KiB per active worker).
  // Swap the entire CachedPage, including both shared_ptr words. A miss
  // still goes through FillCache and its ordinary refcount/lock handling.
  const generation = [...c(0),0xfe,0x11,3,...leb(493912)]
  const slot = [
    ...c(511),0x71,...c(24),0x6c,0x23,29,0x6a,0x21,3,
  ]
  const swap = [0,8,16].flatMap(offset => [
    0x20,1,0x29,3,offset,0x21,6,
    0x20,1,0x20,3,0x29,3,offset,0x37,3,offset,
    0x20,3,0x20,6,0x37,3,offset,
  ])
  const pages = [
    0x23,29,0x45,0x04,0x40,
      ...c(512*24),0x10,...leb(30192),0x24,29,
      0x23,29,...c(0),...c(512*24),0xfc,11,0,
    0x0b,
    0x02,0x40,
      0x20,2,...slot,
      0x20,3,0x28,2,12,0x20,2,0x47,0x0d,0,
      0x20,3,0x28,2,8,0x20,0,0x47,0x0d,0,
      0x20,3,0x29,3,0,...generation,0x52,0x0d,0,
      ...swap,
      // Move the displaced primary entry to its own slot.
      0x20,3,0x21,1,
      0x20,1,0x28,2,12,...slot,...swap,
      ...c(1),0x0f,
    0x0b,
    0x20,1,0x28,2,8,0x04,0x40,
      0x20,1,0x28,2,12,...slot,...swap,
    0x0b,
  ]
  // GuestAddress normally scans every mapped allocation under a lock.
  // Cache only numeric bounds from the last successful lookup. No stale
  // block is dereferenced, even if another worker unmaps it.
  const lookup = [
    0x02,0x40,
      0x20,1,0x23,30,0x47,0x0d,0,
      0x20,2,0x23,31,0x6b,0x22,4,0x23,32,0x4f,0x0d,0,
      ...generation,0x23,34,0x52,0x0d,0,
      0x20,0,0x23,33,0x20,4,0x6a,0x36,2,0,
      0x20,0,...c(1),0x3a,0,4,0x0f,
    0x0b,
  ]
  const remember = [
    0x20,1,0x24,30,
    0x20,3,0x28,2,20,0x24,31,
    0x20,3,0x28,2,16,...c(12),0x74,0x24,32,
    0x20,3,0x28,2,8,...c(12),0x74,0x24,33,
    ...generation,0x24,34,
  ]
  // Read displaced pages in place. A hit does not need to swap two
  // shared_ptr entries back through FillCache. Both caches belong to
  // this worker. Validate owner, page and mapping generation before use.
  const cached = [
    0x02,0x40,
      0x02,0x40,
        ...src.subarray(0x26a3c,0x26a63),
        0x0c,1,
      0x0b,
      0x23,29,0x45,0x0d,1,
      0x23,29,0x20,6,...c(511),0x71,...c(24),0x6c,0x6a,0x22,7,
      0x28,2,8,0x20,0,0x47,0x0d,1,
      0x20,7,0x28,2,12,0x20,6,0x47,0x0d,1,
    0x0b,
    0x20,7,0x29,3,0,...generation,0x52,0x0d,0,
    ...src.subarray(0x26a86,0x26a90),
  ]
  // Vector routines lock and enter JS for aligned 16-byte
  // accesses. These never cross a 4096-byte page. Reuse the scalar
  // loader's TLS initialization, page validation and FillCache fallback.
  // Type 3 = (memory, address) -> pointer. Retain null on lookup failure.
  const vector = [
    1,6,127, // locals 2..7
    0x20,1,...c(4095),0x71,0x21,4,
    0x02,0x40,
      0x02,0x40,...cached,0x20,5,0x0f,0x0b,
      ...src.subarray(0x26a0f,0x26a90),
    0x0b,0x20,5,0x0b,
  ]
  const helper = [...leb(vector.length),...vector]
  // Split the eight hot scalar operations from the slow paths. A hit
  // needs no stack frame, TLS initialization, shared lock or JS calls.
  // [body, bytes, width, original endian conversion + access, signature]
  const scalars = [
    [0x269ea,552,4,0x26a9e,0x26ac9,4],
    [0x27408,517,4,0x274bb,0x274e1,4],
    [0x2760f,570,8,0x276c4,0x2771c,30],
    [0x2784b,605,8,0x27902,0x2795f,4],
    [0x27fcc,486,2,0x2807f,0x2808f,4],
    [0x28c12,532,2,0x28cc7,0x28cdc,4],
    [0x29c50,370,1,0x29cf4,0x29cfb,4],
    [0x29dc4,494,1,0x29e68,0x29e72,4],
  ]
  const types = [3]
  let extra = helper.length
  const scalarEdits = scalars.map(([offset,size,width,start,end,type],i) => {
    const fast = [
      2,5,127,2,126, // locals 3..7 i32, 8..9 i64
      0x02,0x40,
        0x20,1,...c(4095),0x71,0x21,4,
        ...(width === 1 ? [] : [0x20,4,...c(4096-width),0x4b,0x0d,0]),
        ...cached,
        ...src.subarray(start,end),...c(1),0x0f,
      0x0b,
      0x20,0,0x20,1,0x20,2,0x10,...leb(30745+i),0x0b,
    ]
    types.push(type)
    helper.push(...src.subarray(offset-2,offset+size))
    const bytes = [...leb(fast.length),...fast]
    extra += bytes.length
    return [offset-2,size+2,bytes]
  })
  // The locked build repeats the same inlined MappedPointer sequence in
  // thousands of vector routines. Match its lock, aligned address, 16-byte
  // invoke, exception cleanup and final pointer test. Retain the original
  // address arithmetic and the result local. Offsets refer to src only.
  function matches(at, bytes) {
    for (let i=0;i<bytes.length;i++) if (src[at+i] !== bytes[i]) return false
    return true
  }
  const lock = [32,1,16,...leb(30315),35,12,34]
  const args = [65,0,54,2,0,65,...leb(154,true),32,1]
  const aligned = [65,112,113] // address & -16
  const invoke = [65,16,16,24,33]
  const cleanup = [16,...leb(527),26,32]
  // Two paired sites have shared outer exception blocks. Keep their
  // original v22 endpoints alongside the two matching openers below.
  const sites = [[0xd68a41,27,153],[0x1366933,30,156]]
  for (let k=src.indexOf(lock[3],0x29fc3); k>=0 && k<0x1591634; k=src.indexOf(lock[3],k+1)) {
    const pos = k-3
    if (!matches(pos,lock) || !matches(pos+10,args)) continue
    let p = pos+20
    while (p<pos+34 && !matches(p,aligned)) p++
    if (p===pos+34) continue
    p+=3
    if (src[p]===65) {
      if (src[++p]&15) continue // constant displacement must preserve alignment
      while (src[p++]&128) {}
      if (src[p++]!==106) continue
    }
    if (src[p]!==34 || !matches(p+2,invoke)) continue
    const end = p+2
    const result = src[end+5]
    const after = end+6
    if (src[after+18]===2 && pos!==0xd686f2 && pos!==0x13662f1) continue // additional outer control blocks
    for (let q=after+107;q<=after+111;q++) {
      if (!matches(q,cleanup) || src[q+6]!==33 || src[q+8]!==12) continue
      let last=q+9
      while (src[last++]&128) {}
      if (matches(last,[11,32,result,69])) sites.push([pos,end-pos,last+1-pos])
      break
    }
  }
  if (sites.length !== 6054) throw new Error('Unexpected 2P vector layout: '+sites.length)
  const parts = []
  let from = 0
  function edit(offset, length, bytes) {
    if (offset < from) throw new Error('Overlapping 2P adapter edits')
    parts.push(src.subarray(from,offset),new Uint8Array(bytes))
    from = offset + length
  }
  edit(12941,6,[...leb(30526+types.length),...leb(30393+types.length)])
  edit(43470,0,types)
  edit(43482,3,[...leb(210),36])
  edit(43649,0,[...Array(7).fill([127,1,65,0,11]).flat(),126,1,66,0,11,127,1,65,0,11])
  // RealSteelSwapHook increments this atomic after PublishGuestFrame
  // releases its lock. Wake a waiting browser without consuming the
  // previous counter value still on the stack for logging.
  const notify = [...c(swapCounter2P), ...c(1), 0xfe,0,2,0, 0x1a]
  // XMPGetPlaybackController (0x7001B) throttles tight polling loops
  // with a 10 ms sleep. This game queries it during normal frame updates.
  // Allow one free query per worker per swap. Repeated requests in the
  // same swap still reach the SDK sleep, including while swaps are stalled.
  const readSwap = [...c(0),0xfe,0x10,2,...leb(swapCounter2P)]
  const musicThrottle = [
    ...readSwap,0x23,35,0x47,0x04,0x40,
      ...readSwap,0x24,35,0x0c,5, // same exit as original br 4 outside if
    0x0b,
  ]
  // The SDK rounds the remaining WaitMultiple timeout down to whole
  // milliseconds. In the last millisecond it repeatedly locks all handles
  // and crosses into JS to read the clock. Keep the existing timeout check
  // and sleep for min(deadline - now, 1 ms) in nanoseconds after unlock.
  const sleepNs = finiteWaitNs()
  const waitGrowth = sleepNs.length - 16
  edit(107715,4,leb(25854655 + waitGrowth + musicThrottle.length + notify.length + growth + publishGrowth + pages.length + lookup.length + remember.length + extra))
  edit(107719,3,leb(30393+types.length))
  edit(0x22662,1,leb(79 + notify.length))
  edit(0x2267c,0,notify)
  edit(0x2509c,2,leb(3754 + publishGrowth))
  edit(0x2509e,1,[4])
  edit(0x250a5,0,begin)
  edit(0x2519c,0,stream)
  // Bound the larger snapshots to 16 MiB of meshes plus 4 MiB HUD.
  edit(0x251e4,5,c(16*1024*1024))
  edit(0x25215,5,c(5*1024*1024))
  // The snapshot allocation is immediately filled by ReadBytes and is
  // discarded on failure. Avoid clearing the entire texture first.
  edit(0x254eb,9,Array(9).fill(1))
  edit(0x25ef3,0,finish)
  edit(...scalarEdits[0])
  edit(0x26eb5,2,leb(769 + growth))
  edit(0x26f42,8,branches)
  edit(0x27139,0,body)
  for (const entry of scalarEdits.slice(1)) edit(...entry)
  for (const [base,end,length] of sites) {
    // Preserve address arithmetic (including local.tee) and result local.
    const fast = [...src.subarray(base+18,base+end),0x10,...leb(30744),
      ...src.subarray(base+end+4,base+end+6)]
    // Update only the private buffer, without allocating thousands of Blob parts.
    src.set(fast,base)
    src.fill(1,base+fast.length,base+length)
  }
  edit(0x1522e9e,2,leb(1835 + waitGrowth))
  edit(0x15234f6,12,[])
  edit(0x152350d,4,sleepNs)
  // Skip only the repeated low-core warning in the 2P thread scheduler.
  // Leave the scheduling logic and other diagnostics intact.
  edit(0x1591631,2,[0x0c,0])
  edit(0x15bfd63,2,leb(380 + pages.length))
  edit(0x15bfd6a,0,pages)
  edit(0x15c0cf6,2,leb(170 + lookup.length + remember.length))
  edit(0x15c0cfb,0,lookup)
  edit(0x15c0d33,0,remember)
  edit(0x16d4b46,2,leb(7475 + musicThrottle.length))
  edit(0x16d6213,0,musicThrottle)
  edit(25962374,0,helper)
  return new Blob([...parts,src.subarray(from)],{type:'application/wasm'})
}

// WaitMultiple checks now < deadline before this expression.
function finiteWaitNs() {
  const millisecond = [0x42,0xc0,0x84,0x3d] // i64.const 1000000
  return [
    0x20,13,0x20,15,0x7d,0x22,15, // remaining = deadline - now
    ...millisecond,
    0x20,15,...millisecond,0x53,0x1b, // select the shorter duration
  ]
}

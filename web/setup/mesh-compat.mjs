// Compatibility adapter for the exact original 2P capture ABI. The user's
// ZIP stays untouched. Never apply offsets to a different compiler output.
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
  // The six hot vector routines (820BD590, 820BD2E0, 820BD0C0,
  // 821BC720, 82255D48, 8225D370) lock and enter JS for aligned 16-byte
  // accesses. These never cross a 4096-byte page. Reuse the scalar
  // loader's TLS initialization, page validation and FillCache fallback.
  // Type 3 = (memory, address) -> pointer. Retain null on lookup failure.
  const vector = [
    1,6,127, // locals 2..7
    0x20,1,...c(4095),0x71,0x21,4,
    0x02,0x40,
    ...src.subarray(0x26a0f,0x26a90),
    0x0b,0x20,5,0x0b,
  ]
  const helper = [...leb(vector.length),...vector]
  // Original lock offset, end of address expression, end of unlock.
  const sites = [
    [0x13da06,31,156], [0x13ddf0,27,152], [0x13dec8,27,152], [0x13dfc8,27,152],
    [0x13e104,27,152], [0x13e3a4,27,152], [0x13e4a2,30,155], [0x13e57a,30,155],
    [0x13e6a6,30,155], [0x13e776,27,152], [0x13ea54,27,152], [0x13eb52,30,155],
    [0x13ec2a,30,155], [0x13ed56,30,155], [0x13ee26,27,152], [0x13f104,27,152],
    [0x13f202,30,155], [0x13f2da,30,155], [0x13f406,30,155], [0x13f4d6,27,152],
    [0x13f78a,31,156], [0x13f863,30,155], [0x13f98f,30,155], [0x13fa5f,27,152],
    [0x13fbf2,27,152], [0x1400d8,32,157], [0x502ef5,31,156], [0x5032c3,27,152],
    [0x50339b,27,152], [0x50349b,27,152], [0x5035d7,27,152], [0x503877,27,152],
    [0x503975,30,155], [0x503a4d,30,155], [0x503b79,30,155], [0x503c49,27,152],
    [0x503f27,27,152], [0x504025,30,155], [0x5040fd,30,155], [0x504229,30,155],
    [0x5042f9,27,152], [0x5045ad,31,156], [0x504686,30,155], [0x5047b2,30,155],
    [0x504882,27,152], [0x50499c,27,152], [0x504e88,32,157], [0xd686f2,27,155],
    [0xd68a41,27,153], [0x114a033,27,151], [0x114a122,27,151], [0x114a22f,32,156],
    [0x114a332,27,151], [0x114a419,32,156], [0x114a51c,27,151], [0x114a603,32,156],
    [0x114a706,27,151], [0x114a7f4,27,151], [0x114a8c7,30,154], [0x114a99d,30,154],
    [0x114aa73,30,154], [0x114ab76,27,151], [0x114ac86,27,151], [0x114ad7e,27,151],
    [0x11d2398,31,156], [0x11d273b,27,152], [0x11d2813,27,152], [0x11d2913,27,152],
    [0x11d2a4f,27,152], [0x11d2cf3,27,152], [0x11d2df1,30,155], [0x11d2ec9,30,155],
    [0x11d2ff5,30,155], [0x11d30c5,27,152], [0x11d338c,27,152], [0x11d348a,30,155],
    [0x11d3562,30,155], [0x11d368e,30,155], [0x11d375e,27,152], [0x11d3bd1,32,157],
    [0x13662f1,30,158], [0x13663f8,30,154], [0x13664e7,30,154], [0x13665bf,30,154],
    [0x13666ae,30,154], [0x1366785,30,154], [0x136685c,30,154], [0x1366933,30,156],
  ]
  const parts = []
  let from = 0
  function edit(offset, length, bytes) {
    if (offset < from) throw new Error('Overlapping 2P adapter edits')
    parts.push(src.subarray(from,offset),new Uint8Array(bytes))
    from = offset + length
  }
  edit(12941,6,[...leb(30527),...leb(30394)])
  edit(43470,0,[3])
  edit(43482,3,[...leb(205),35])
  edit(43649,0,[...Array(7).fill([127,1,65,0,11]).flat(),126,1,66,0,11])
  edit(107715,4,leb(25854655 + growth + publishGrowth + pages.length + lookup.length + remember.length + helper.length))
  edit(107719,3,leb(30394))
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
  edit(0x26eb5,2,leb(769 + growth))
  edit(0x26f42,8,branches)
  edit(0x27139,0,body)
  for (const [base,end,length] of sites) {
    // Preserve address arithmetic (including local.tee) and result local.
    const fast = [...src.subarray(base+18,base+end),0x10,...leb(30744),
      ...src.subarray(base+end+4,base+end+6)]
    edit(base,length,[...fast,...Array(length-fast.length).fill(1)])
  }
  // Skip only the repeated low-core warning in the 2P thread scheduler.
  // Leave the scheduling logic and other diagnostics intact.
  edit(0x1591631,2,[0x0c,0])
  edit(0x15bfd63,2,leb(380 + pages.length))
  edit(0x15bfd6a,0,pages)
  edit(0x15c0cf6,2,leb(170 + lookup.length + remember.length))
  edit(0x15c0cfb,0,lookup)
  edit(0x15c0d33,0,remember)
  edit(25962374,0,helper)
  return new Blob([...parts,src.subarray(from)],{type:'application/wasm'})
}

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
  const growth = body.length + branches.length - 8
  const parts = []
  let from = 0
  function edit(offset, length, bytes) {
    parts.push(src.subarray(from,offset),new Uint8Array(bytes))
    from = offset + length
  }
  edit(43482,3,[...leb(175),29])
  edit(43649,0,[127,1,65,0,11,127,1,65,0,11])
  edit(107715,4,leb(25854655 + growth + stream.length))
  edit(0x2509c,2,leb(3754 + stream.length))
  edit(0x2519c,0,stream)
  // Bound the larger snapshots to 16 MiB of meshes plus 4 MiB HUD.
  edit(0x251e4,5,c(16*1024*1024))
  edit(0x25215,5,c(5*1024*1024))
  // The snapshot allocation is immediately filled by ReadBytes and is
  // discarded on failure. Avoid clearing the entire texture first.
  edit(0x254eb,9,Array(9).fill(1))
  edit(0x26eb5,2,leb(769 + growth))
  edit(0x26f42,8,branches)
  edit(0x27139,0,body)
  // Skip only the repeated low-core warning in the 2P thread scheduler.
  // Leave the scheduling logic and other diagnostics intact.
  edit(0x1591631,2,[0x0c,0])
  return new Blob([...parts,src.subarray(from)],{type:'application/wasm'})
}

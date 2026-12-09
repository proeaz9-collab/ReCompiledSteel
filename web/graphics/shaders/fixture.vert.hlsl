#define s16_Texture2DDescriptorIndex vk::RawBufferLoad<uint>(g_PushConstants.SharedConstants + 64)
#define s16_SamplerDescriptorIndex vk::RawBufferLoad<uint>(g_PushConstants.SharedConstants + 304)

void main(in uint vertexId : SV_VertexID, out float4 position : SV_Position,
          out float2 uv : TEXCOORD0, out float weight : TEXCOORD1)
{
    uv = float2((vertexId << 1u) & 2u, vertexId & 2u);
    position = float4(uv * float2(2.0, -2.0) + float2(-1.0, 1.0), 0.0, 1.0);
    weight = tfetch2D(s16_Texture2DDescriptorIndex, s16_SamplerDescriptorIndex,
                      float2(0.5, 0.5), float2(0.0, 0.0)).r;
}

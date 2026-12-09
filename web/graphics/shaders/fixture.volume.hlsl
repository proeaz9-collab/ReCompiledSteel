#define s7_Texture3DDescriptorIndex vk::RawBufferLoad<uint>(g_PushConstants.SharedConstants + 108)
#define s7_SamplerDescriptorIndex vk::RawBufferLoad<uint>(g_PushConstants.SharedConstants + 268)
#define s9_TextureCubeDescriptorIndex vk::RawBufferLoad<uint>(g_PushConstants.SharedConstants + 196)
#define s9_SamplerDescriptorIndex vk::RawBufferLoad<uint>(g_PushConstants.SharedConstants + 276)

float4 main(in float3 uv : TEXCOORD0) : SV_Target0
{
    CubeMapData data = (CubeMapData)0;
    float4 direction = cube(float4(uv, 0.0), data);
    return tfetch3D(s7_Texture3DDescriptorIndex, s7_SamplerDescriptorIndex, uv)
         * tfetchCube(s9_TextureCubeDescriptorIndex, s9_SamplerDescriptorIndex, direction.xyz, data);
}

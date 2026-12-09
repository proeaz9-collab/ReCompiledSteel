#define s0_Texture2DDescriptorIndex vk::RawBufferLoad<uint>(g_PushConstants.SharedConstants + 0)
#define s0_SamplerDescriptorIndex vk::RawBufferLoad<uint>(g_PushConstants.SharedConstants + 240)
#define g_Tint vk::RawBufferLoad<float4>(g_PushConstants.PixelShaderConstants + 16)

float4 main(in float2 uv : TEXCOORD0, in float weight : TEXCOORD1) : SV_Target0
{
    float4 sampled = tfetch2D(s0_Texture2DDescriptorIndex, s0_SamplerDescriptorIndex, uv, float2(0, 0));
    float2 weights = getWeights2D(s0_Texture2DDescriptorIndex, s0_SamplerDescriptorIndex, uv, float2(0, 0));
    float4 color = 0.0;
	uint pc = 0;
	while (true)
	{
		switch (pc)
		{
		case 0:
			if (!(g_SpecConstants() & SPEC_CONSTANT_ALPHA_TEST))
			{
				pc = 2;
				continue;
			}
			color = clamp(sampled * g_Tint, FLT_MIN, FLT_MAX);
		case 1:
			color *= weight;
			break;
		case 2:
			color = float4(weights, 0.0, 1.0);
			break;
		}
		break;
	}
    return color;
}

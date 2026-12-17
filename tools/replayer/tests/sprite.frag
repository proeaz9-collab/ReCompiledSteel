#version 450
layout(location=0) in vec2 uv;
layout(location=0) out vec4 color;
layout(set=0,binding=0) uniform texture2D images[1024];
layout(set=3,binding=0) uniform sampler samplers[16];
layout(set=4,binding=0) readonly buffer Bank {uint data[];};
layout(push_constant) uniform Push {uint v,p,s;} push;
void main(){color=texture(sampler2D(images[data[push.s/4]],samplers[0]),uv);}

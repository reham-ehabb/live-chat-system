/** @type {import('next').NextConfig} */
const nextConfig = {
  // Strict mode mounts components twice in development, which would open and close
  // an extra socket on every page load and show fake join/leave notices in the demo.
  reactStrictMode: false,
};

export default nextConfig;

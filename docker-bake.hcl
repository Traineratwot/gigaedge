variable "IMAGE" {
  default = "gigaedge:latest"
}

variable "PLATFORMS" {
  default = "linux/amd64,linux/arm64"
}

group "default" {
  targets = ["multiarch"]
}

target "multiarch" {
  context = "."
  dockerfile = "Dockerfile"
  platforms = split(",", PLATFORMS)
  tags = [IMAGE]
}

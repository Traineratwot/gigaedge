cmake_minimum_required(VERSION 3.16)
project(gigaedge_media_adapter C CXX)

set(CMAKE_CXX_STANDARD 17)
get_filename_component(GIGA_EDGE_SDK_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/../.." ABSOLUTE)
set(GIGA_EDGE_DEPS_BUILD "${GIGA_EDGE_SDK_ROOT}/build_linux_x86_64" CACHE PATH
    "SDK build directory with the built dependencies (install/)")
if(NOT CMAKE_PREFIX_PATH)
  set(CMAKE_PREFIX_PATH "${GIGA_EDGE_DEPS_BUILD}/install")
endif()
set(CMAKE_FIND_USE_PACKAGE_REGISTRY OFF)
if(NOT Protobuf_PROTOC_EXECUTABLE AND EXISTS "${GIGA_EDGE_DEPS_BUILD}/dependencies/host_tools_install/bin/protoc")
  set(Protobuf_PROTOC_EXECUTABLE "${GIGA_EDGE_DEPS_BUILD}/dependencies/host_tools_install/bin/protoc")
  set(protobuf_PROTOC_EXECUTABLE "${Protobuf_PROTOC_EXECUTABLE}")
endif()
set(PRESET offline_assistant CACHE STRING "SDK preset")
set(BUILD_TESTING OFF)
set(ARCHIVE_SUPPORT OFF)
add_subdirectory("${GIGA_EDGE_SDK_ROOT}" giga_edge_sdk)

add_executable(gigaedge_media_adapter media_adapter.cpp)
target_link_libraries(
  gigaedge_media_adapter PRIVATE giga_edge_runtime model_layout_lib mcp_http_module web_transport_curl_module
)

add_executable(gigaedge_tts tts_tool.cpp)
target_link_libraries(gigaedge_tts PRIVATE giga_edge_runtime)

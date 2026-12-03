Pod::Spec.new do |s|
  s.name           = 'TearsheetWebSession'
  s.version        = '1.0.0'
  s.summary        = 'Removes the web site data of the sign-in web view and counts its cookies (a number only)'
  s.description    = 'Own small module. It never returns the name or the value of a cookie.'
  s.license        = 'UNLICENSED'
  s.author         = 'Studio Edge'
  s.homepage       = 'https://github.com/studio-edge/tearsheet-collector-ios'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/studio-edge/tearsheet-collector-ios.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end

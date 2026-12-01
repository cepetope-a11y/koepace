Pod::Spec.new do |s|
  s.name           = 'KoepaceRunner'
  s.version        = '1.0.0'
  s.summary        = 'KoePacer: voice cues at planned times'
  s.description    = 'Speaks planned race points in the background and posts point notifications.'
  s.author         = 'makatomaker'
  s.homepage       = 'https://makatomakerapps.github.io/koepacer/'
  s.license        = { :type => 'Proprietary' }
  s.platforms      = { :ios => '15.1' }
  s.source         = { :git => '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES', 'SWIFT_COMPILATION_MODE' => 'wholemodule' }
  s.source_files = '**/*.{h,m,swift}'
end

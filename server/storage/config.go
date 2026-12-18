package storage

import (
	"fmt"
	"os"
	"path"
	"strings"
)

const (
	envBucket          = "STORAGE_S3_BUCKET"
	envEndpoint        = "STORAGE_S3_ENDPOINT"
	envRegion          = "STORAGE_S3_REGION"
	envAccessKeyID     = "STORAGE_S3_ACCESS_KEY_ID"
	envSecretAccessKey = "STORAGE_S3_SECRET_ACCESS_KEY"
	envPrefix          = "STORAGE_S3_PREFIX"
	envBaseURL         = "STORAGE_S3_BASE_URL"
)

// Config contains the runtime bucket configuration for blob storage.
type Config struct {
	Bucket          string
	Endpoint        string
	Region          string
	AccessKeyID     string
	SecretAccessKey string
	Prefix          string
	BaseURL         string
}

func LoadConfigFromEnv() (Config, error) {
	cfg := Config{
		Bucket:          strings.TrimSpace(os.Getenv(envBucket)),
		Endpoint:        strings.TrimSpace(os.Getenv(envEndpoint)),
		Region:          strings.TrimSpace(os.Getenv(envRegion)),
		AccessKeyID:     strings.TrimSpace(os.Getenv(envAccessKeyID)),
		SecretAccessKey: strings.TrimSpace(os.Getenv(envSecretAccessKey)),
		Prefix:          normalizePrefix(os.Getenv(envPrefix)),
		BaseURL:         strings.TrimSpace(os.Getenv(envBaseURL)),
	}
	return cfg, cfg.Validate()
}

func (c Config) Validate() error {
	var missing []string
	if c.Bucket == "" {
		missing = append(missing, envBucket)
	}
	if c.Endpoint == "" {
		missing = append(missing, envEndpoint)
	}
	if c.Region == "" {
		missing = append(missing, envRegion)
	}
	if c.AccessKeyID == "" {
		missing = append(missing, envAccessKeyID)
	}
	if c.SecretAccessKey == "" {
		missing = append(missing, envSecretAccessKey)
	}
	if len(missing) > 0 {
		return fmt.Errorf("storage: missing required environment variables: %s", strings.Join(missing, ", "))
	}
	return nil
}

func normalizePrefix(raw string) string {
	prefix := strings.TrimSpace(raw)
	if prefix == "" {
		return ""
	}
	cleaned := path.Clean(strings.ReplaceAll(prefix, "\\", "/"))
	switch cleaned {
	case ".", "/", "":
		return ""
	default:
		return strings.Trim(cleaned, "/")
	}
}

// RecoveryConfig shares only the endpoint and region with the uploads client.
// Never fall back to the upload credentials or its key prefix.
func RecoveryConfig() (Config, error) {
	cfg, err := LoadConfigFromEnv()
	if err != nil {
		return Config{}, err
	}
	recovery := Config{
		Endpoint: cfg.Endpoint, Region: cfg.Region,
		Bucket:          strings.TrimSpace(os.Getenv("RECOVERY_S3_BUCKET")),
		AccessKeyID:     strings.TrimSpace(os.Getenv("RECOVERY_S3_ACCESS_KEY_ID")),
		SecretAccessKey: strings.TrimSpace(os.Getenv("RECOVERY_S3_SECRET_ACCESS_KEY")),
	}
	if recovery.Bucket == "" || recovery.AccessKeyID == "" || recovery.SecretAccessKey == "" {
		return Config{}, fmt.Errorf("storage: set RECOVERY_S3_BUCKET, RECOVERY_S3_ACCESS_KEY_ID and RECOVERY_S3_SECRET_ACCESS_KEY before purge or recovery")
	}
	if strings.EqualFold(recovery.Bucket, cfg.Bucket) || recovery.AccessKeyID == cfg.AccessKeyID {
		return Config{}, fmt.Errorf("storage: recovery requires a separate bucket and access key")
	}
	return recovery, nil
}
